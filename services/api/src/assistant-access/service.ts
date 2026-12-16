import { tokenHash, DomainError } from "@samvev/core";
import type { DbClient } from "../db.ts";
import { pool, transaction } from "../db.ts";

export const ASSISTANT_TOKEN_PREFIX = "sv_assistant_";
export const ASSISTANT_SCOPES = [
  "mcp:people:read",
  "mcp:displays:read",
  "mcp:displays:setup:read",
  "mcp:displays:layout:write",
  "mcp:displays:appearance:write",
  "assistant:display-grants:write",
  "assistant:plan-kinds:read",
  "assistant:plan-kinds:write",
  "assistant:plans:upload",
  "assistant:operations:read",
] as const;
export type AssistantScope = (typeof ASSISTANT_SCOPES)[number];
const assistantScopeSet = new Set<string>(ASSISTANT_SCOPES);
const displayLayoutScopes = ["mcp:displays:read", "mcp:displays:setup:read", "mcp:displays:layout:write"] as const;
const displaySetupWriteScopes = [...displayLayoutScopes, "mcp:displays:appearance:write"] as const;
const displayGrantWriteScopes = ["mcp:displays:read", "assistant:display-grants:write"] as const;
const safeCalendarErrorCodes = new Set([
  "CALENDAR_AUTHORIZATION_UNAVAILABLE", "CALENDAR_CLIENT_CONFIGURATION_INVALID", "CALENDAR_CONSENT_DENIED", "CALENDAR_DEVICE_CODE_EXPIRED",
  "CALENDAR_ICS_ACCESS_DENIED", "CALENDAR_ICS_BUSY", "CALENDAR_ICS_HTTP_ERROR", "CALENDAR_ICS_INVALID", "CALENDAR_ICS_NETWORK_ERROR",
  "CALENDAR_ICS_PARSE_FAILED", "CALENDAR_ICS_PARSE_LIMIT", "CALENDAR_ICS_PARSE_TIMEOUT", "CALENDAR_ICS_TIMEOUT", "CALENDAR_ICS_TOO_LARGE",
  "CALENDAR_ICS_UNSUPPORTED", "CALENDAR_ICS_URL_CHANGED", "CALENDAR_OAUTH_FAILED", "CALENDAR_PARTIAL_SYNC_FAILED",
  "CALENDAR_HA_REGISTRY_TOO_LARGE",
  "CALENDAR_REAUTHORIZATION_REQUIRED", "CALENDAR_REMOTE_REVOCATION_UNCONFIRMED", "CALENDAR_RETRY_PENDING", "CALENDAR_SOURCE_SYNC_FAILED",
  "CALENDAR_SOURCE_USE_ICS", "CALENDAR_SYNC_FAILED", "CALENDAR_SYNC_SUPERSEDED",
]);

export type AssistantPrincipal = {
  id: string;
  tokenHash: string;
  installationId: string;
  householdId: string;
  name: string;
  scopes: AssistantScope[];
  expiresAt: Date;
};

export type AssistantAdminActor = {
  accountId: string;
  sessionId: string;
  installationId: string;
  membershipId: string;
  householdId: string;
};

type DisplaySetupInput = {
  name: string;
  cards: string[];
  cardOrder: string[];
  familyLayoutEnabled: boolean;
  allSources: boolean;
  allSensors: boolean;
  personIds: string[];
  sourceIds: string[];
  calendarSourceIds: string[];
  sensorIds: string[];
  locale: "en" | "nb";
  theme: "light" | "dark" | "system";
};

type DisplayUpdate = {
  name?: string;
  setupId?: string;
  locale?: "en" | "nb" | null;
  theme?: "light" | "dark" | "system" | null;
  privacyMode?: boolean;
  externalItemsEnabled?: boolean;
  birthdayMode?: "off" | "all";
  personIdsOverride?: string[] | null;
  profilePersonIds?: string[];
  birthdayPersonIds?: string[];
};

function mapKey(row: any) {
  return {
    id: row.id,
    name: row.name,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    expiresAt: new Date(row.expires_at).toISOString(),
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    scopes: row.scopes as string[],
  };
}

function safeCalendarError(code: unknown, details: unknown) {
  if (typeof code !== "string") return null;
  const numericDetails: Record<string, number> = {};
  if (details && typeof details === "object" && !Array.isArray(details)) {
    for (const key of ["observedBytes", "declaredBytes", "maxBytes", "maxOccurrences"] as const) {
      const value = (details as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) numericDetails[key] = value;
    }
  }
  return { code: safeCalendarErrorCodes.has(code) ? code : "CALENDAR_ERROR", details: Object.keys(numericDetails).length ? numericDetails : null };
}

async function liveAdmin(client: DbClient, actor: AssistantAdminActor) {
  const row = (
    await client.query(
      `SELECT membership.id FROM sessions session
       JOIN accounts account ON account.id=session.account_id
       JOIN memberships membership ON membership.account_id=account.id AND membership.household_id=$2
       JOIN households household ON household.id=membership.household_id AND household.installation_id=$5
       WHERE session.id=$1 AND session.account_id=$3 AND session.revoked_at IS NULL
         AND session.expires_at>clock_timestamp() AND account.disabled_at IS NULL
         AND membership.id=$4 AND membership.capabilities ? 'household.manage'
       FOR SHARE OF session,account,membership,household`,
      [actor.sessionId, actor.householdId, actor.accountId, actor.membershipId, actor.installationId],
    )
  ).rows[0];
  if (!row) throw new DomainError("FORBIDDEN", 403);
}

async function assistantAudit(
  client: DbClient,
  actor: AssistantPrincipal,
  action: string,
  subjectType: string,
  subjectId?: string,
  metadata: Record<string, unknown> = {},
) {
  await client.query(
    `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id,metadata)
     VALUES($1,$2,'assistant',$3,$4,$5,$6,$7)`,
    [actor.installationId, actor.householdId, actor.id, action, subjectType, subjectId ?? null, JSON.stringify(metadata)],
  );
}

export async function lockAssistantAuthority(
  client: DbClient,
  actor: AssistantPrincipal,
  scope: AssistantScope | readonly AssistantScope[],
) {
  const row = (
    await client.query<{ scopes: string[] }>(
      `SELECT key.scopes FROM assistant_access_keys key
       JOIN households household ON household.id=key.household_id AND household.installation_id=key.installation_id
       WHERE key.id=$1 AND key.household_id=$2 AND key.installation_id=$3 AND key.token_hash=$4
         AND key.revoked_at IS NULL AND key.expires_at>clock_timestamp()
       FOR UPDATE OF key`,
      [actor.id, actor.householdId, actor.installationId, actor.tokenHash],
    )
  ).rows[0];
  if (!row) throw new DomainError("UNAUTHENTICATED", 401);
  const required = typeof scope === "string" ? [scope] : scope;
  if (!required.every((permission) => row.scopes.includes(permission))) throw new DomainError("FORBIDDEN", 403);
  await client.query(
    `UPDATE assistant_access_keys SET last_used_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1`,
    [actor.id],
  );
}

async function withAuthority<T>(
  actor: AssistantPrincipal,
  scope: AssistantScope | readonly AssistantScope[],
  operation: (client: DbClient) => Promise<T>,
): Promise<T> {
  return transaction(async (client) => {
    await lockAssistantAuthority(client, actor, scope);
    return operation(client);
  });
}

async function setupResponse(client: DbClient, householdId: string, setupId: string) {
  const setup = (
    await client.query<any>(
      `SELECT id,name,revision,cards,card_order,family_layout_enabled,all_sources,all_sensors,locale,theme,is_default
       FROM display_setups WHERE household_id=$1 AND id=$2`,
      [householdId, setupId],
    )
  ).rows[0];
  if (!setup) throw new DomainError("NOT_FOUND", 404);
  const [people, sources, calendarSources, sensors] = await Promise.all([
    client.query<{ person_id: string }>(`SELECT person_id FROM display_setup_people WHERE household_id=$1 AND setup_id=$2 ORDER BY person_id`, [householdId, setupId]),
    client.query<{ connection_id: string }>(`SELECT connection_id FROM display_setup_sources WHERE household_id=$1 AND setup_id=$2 ORDER BY connection_id`, [householdId, setupId]),
    client.query<{ source_id: string }>(`SELECT source_id FROM display_setup_calendar_sources WHERE household_id=$1 AND setup_id=$2 ORDER BY source_id`, [householdId, setupId]),
    client.query<{ sensor_id: string }>(`SELECT sensor_id FROM display_setup_sensors WHERE household_id=$1 AND setup_id=$2 ORDER BY sensor_id`, [householdId, setupId]),
  ]);
  return {
    id: setup.id,
    name: setup.name,
    revision: setup.revision,
    cards: setup.cards,
    cardOrder: setup.card_order,
    familyLayoutEnabled: setup.family_layout_enabled,
    allSources: setup.all_sources,
    allSensors: setup.all_sensors,
    personIds: people.rows.map((row) => row.person_id),
    sourceIds: sources.rows.map((row) => row.connection_id),
    calendarSourceIds: calendarSources.rows.map((row) => row.source_id),
    sensorIds: sensors.rows.map((row) => row.sensor_id),
    locale: setup.locale,
    theme: setup.theme,
    isDefault: setup.is_default,
  };
}

async function validateSetupSelections(client: DbClient, householdId: string, input: DisplaySetupInput) {
  const checks = await Promise.all([
    client.query(`SELECT id FROM persons WHERE household_id=$1 AND id=ANY($2::uuid[])`, [householdId, input.personIds]),
    client.query(`SELECT id FROM integration_connections WHERE household_id=$1 AND id=ANY($2::uuid[])`, [householdId, input.sourceIds]),
    client.query(`SELECT id FROM calendar_sources WHERE household_id=$1 AND id=ANY($2::uuid[])`, [householdId, input.calendarSourceIds]),
    client.query(`SELECT id FROM home_assistant_temperature_sensors WHERE household_id=$1 AND id=ANY($2::uuid[])`, [householdId, input.sensorIds]),
  ]);
  const selections = [input.personIds, input.sourceIds, input.calendarSourceIds, input.sensorIds];
  for (let index = 0; index < checks.length; index += 1) {
    if (checks[index]!.rowCount !== new Set(selections[index]).size) throw new DomainError("NOT_FOUND", 404);
  }
}

async function writeSetupSelections(client: DbClient, householdId: string, setupId: string, input: DisplaySetupInput) {
  await validateSetupSelections(client, householdId, input);
  for (const table of ["display_setup_people", "display_setup_sources", "display_setup_calendar_sources", "display_setup_sensors"]) {
    await client.query(`DELETE FROM ${table} WHERE household_id=$1 AND setup_id=$2`, [householdId, setupId]);
  }
  for (const id of input.personIds) await client.query(`INSERT INTO display_setup_people(household_id,setup_id,person_id) VALUES($1,$2,$3)`, [householdId, setupId, id]);
  for (const id of input.sourceIds) await client.query(`INSERT INTO display_setup_sources(household_id,setup_id,connection_id) VALUES($1,$2,$3)`, [householdId, setupId, id]);
  for (const id of input.calendarSourceIds) await client.query(`INSERT INTO display_setup_calendar_sources(household_id,setup_id,source_id) VALUES($1,$2,$3)`, [householdId, setupId, id]);
  for (const id of input.sensorIds) await client.query(`INSERT INTO display_setup_sensors(household_id,setup_id,sensor_id) VALUES($1,$2,$3)`, [householdId, setupId, id]);
}

async function displayResponse(client: DbClient, householdId: string, displayId: string) {
  const row = (
    await client.query<any>(
      `SELECT display.id,display.name,display.setup_id,COALESCE(display.locale,setup.locale) locale,
        COALESCE(display.theme,setup.theme) theme,display.locale locale_override,display.theme theme_override,
        display.privacy_mode,display.external_items_enabled,display.birthday_mode,display.person_ids_override,
        display.last_seen_at,display.created_at,
        COALESCE((SELECT json_agg(person_id ORDER BY person_id) FROM display_person_grants grant_row WHERE grant_row.household_id=display.household_id AND grant_row.display_id=display.id AND grant_row.profile_allowed),'[]') profile_person_ids,
        COALESCE((SELECT json_agg(person_id ORDER BY person_id) FROM display_person_grants grant_row WHERE grant_row.household_id=display.household_id AND grant_row.display_id=display.id AND grant_row.birthday_allowed),'[]') birthday_person_ids
       FROM displays display JOIN display_setups setup ON setup.id=display.setup_id AND setup.household_id=display.household_id
       WHERE display.household_id=$1 AND display.id=$2 AND display.revoked_at IS NULL`,
      [householdId, displayId],
    )
  ).rows[0];
  if (!row) throw new DomainError("NOT_FOUND", 404);
  const [plan, board] = await Promise.all([
    client.query<any>(`SELECT summary_read,original_read,revision FROM display_plan_grants WHERE household_id=$1 AND display_id=$2`, [householdId, displayId]),
    client.query<any>(`SELECT grocery_read,dinner_read,revision FROM display_board_read_grants WHERE household_id=$1 AND display_id=$2`, [householdId, displayId]),
  ]);
  return {
    id: row.id,
    name: row.name,
    setupId: row.setup_id,
    locale: row.locale,
    theme: row.theme,
    localeOverride: row.locale_override,
    themeOverride: row.theme_override,
    privacyMode: row.privacy_mode,
    externalItemsEnabled: row.external_items_enabled,
    birthdayMode: row.birthday_mode,
    personIdsOverride: row.person_ids_override,
    profilePersonIds: row.profile_person_ids,
    birthdayPersonIds: row.birthday_person_ids,
    lastSeenAt: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    planGrant: plan.rows[0]
      ? { summaryRead: plan.rows[0].summary_read, originalRead: plan.rows[0].original_read, revision: plan.rows[0].revision }
      : null,
    boardReadGrants: board.rows[0]
      ? { groceryRead: board.rows[0].grocery_read, dinnerRead: board.rows[0].dinner_read, revision: board.rows[0].revision }
      : null,
  };
}

async function updatePersonGrants(
  client: DbClient,
  householdId: string,
  displayId: string,
  profileIds?: string[],
  birthdayIds?: string[],
) {
  const requested = [...(profileIds ?? []), ...(birthdayIds ?? [])];
  if (requested.length) {
    const selected = await client.query(
      `SELECT person.id FROM persons person JOIN displays display ON display.household_id=person.household_id AND display.id=$2
       WHERE person.household_id=$1 AND person.id=ANY($3::uuid[])
         AND person.id=ANY(COALESCE(display.person_ids_override,ARRAY(SELECT choice.person_id FROM display_setup_people choice WHERE choice.household_id=$1 AND choice.setup_id=display.setup_id)))`,
      [householdId, displayId, requested],
    );
    if (selected.rowCount !== new Set(requested).size) throw new DomainError("VALIDATION_FAILED", 400, { reason: "display_person_not_selected" });
  }
  if (profileIds) {
    await client.query(`DELETE FROM display_person_grants WHERE household_id=$1 AND display_id=$2 AND profile_allowed AND NOT birthday_allowed AND NOT(person_id=ANY($3::uuid[]))`, [householdId, displayId, profileIds]);
    await client.query(`UPDATE display_person_grants SET profile_allowed=false WHERE household_id=$1 AND display_id=$2 AND profile_allowed AND birthday_allowed AND NOT(person_id=ANY($3::uuid[]))`, [householdId, displayId, profileIds]);
    for (const id of profileIds) await client.query(`INSERT INTO display_person_grants(household_id,display_id,person_id,profile_allowed) VALUES($1,$2,$3,true) ON CONFLICT(display_id,person_id) DO UPDATE SET profile_allowed=true`, [householdId, displayId, id]);
  }
  if (birthdayIds) {
    await client.query(`DELETE FROM display_person_grants WHERE household_id=$1 AND display_id=$2 AND birthday_allowed AND NOT profile_allowed AND NOT(person_id=ANY($3::uuid[]))`, [householdId, displayId, birthdayIds]);
    await client.query(`UPDATE display_person_grants SET birthday_allowed=false WHERE household_id=$1 AND display_id=$2 AND birthday_allowed AND profile_allowed AND NOT(person_id=ANY($3::uuid[]))`, [householdId, displayId, birthdayIds]);
    for (const id of birthdayIds) await client.query(`INSERT INTO display_person_grants(household_id,display_id,person_id,birthday_allowed) VALUES($1,$2,$3,true) ON CONFLICT(display_id,person_id) DO UPDATE SET birthday_allowed=true`, [householdId, displayId, id]);
  }
}

export class AssistantAccessService {
  async authenticate(authorization: unknown): Promise<AssistantPrincipal> {
    const match = typeof authorization === "string"
      ? new RegExp(`^Bearer (${ASSISTANT_TOKEN_PREFIX}[A-Za-z0-9_-]{43,256})$`, "i").exec(authorization)
      : null;
    if (!match) throw new DomainError("UNAUTHENTICATED", 401);
    const hash = tokenHash(match[1]!);
    const row = (
      await pool.query<any>(
        `SELECT id,token_hash,installation_id,household_id,name,scopes,expires_at
         FROM assistant_access_keys WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
        [hash],
      )
    ).rows[0];
    if (!row) throw new DomainError("UNAUTHENTICATED", 401);
    return { id: row.id, tokenHash: row.token_hash, installationId: row.installation_id, householdId: row.household_id, name: row.name, scopes: row.scopes, expiresAt: row.expires_at };
  }

  async listKeys(actor: AssistantAdminActor) {
    return transaction(async (client) => {
      await liveAdmin(client, actor);
      const rows = await client.query(
        `SELECT id,name,last_used_at,expires_at,revoked_at,scopes FROM assistant_access_keys WHERE household_id=$1 ORDER BY created_at,id`,
        [actor.householdId],
      );
      return { keys: rows.rows.map(mapKey) };
    });
  }

  async issueForOperator(input:{name:string;tokenHash:string;expiresAt:Date;householdId?:string;scopes?:string[]}){
    if(!/^[a-f0-9]{64}$/.test(input.tokenHash)||input.name.trim().length<1||input.name.trim().length>80)throw new DomainError("VALIDATION_FAILED",400);
    const scopes=[...new Set(input.scopes??ASSISTANT_SCOPES)];
    if(scopes.length!==(input.scopes??ASSISTANT_SCOPES).length||!scopes.length||scopes.some((scope)=>!assistantScopeSet.has(scope)))throw new DomainError("VALIDATION_FAILED",400,{reason:"assistant_scopes_invalid"});
    const lifetime=input.expiresAt.getTime()-Date.now();
    if(!Number.isFinite(lifetime)||lifetime<=0||lifetime>366*86_400_000)throw new DomainError("VALIDATION_FAILED",400,{reason:"assistant_expiry_invalid"});
    return transaction(async(client)=>{
      const households=await client.query<{id:string;installation_id:string}>(
        `SELECT id,installation_id FROM households WHERE data_kind='live' AND ($1::uuid IS NULL OR id=$1) ORDER BY created_at,id FOR UPDATE`,
        [input.householdId??null],
      );
      if(households.rowCount!==1)throw new DomainError("CONFLICT",409,{reason:households.rowCount?'assistant_household_ambiguous':'assistant_household_not_found'});
      const household=households.rows[0]!;
      const duplicate=await client.query(`SELECT id FROM assistant_access_keys WHERE household_id=$1 AND lower(name)=lower($2) AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`,[household.id,input.name.trim()]);
      if(duplicate.rowCount)throw new DomainError("CONFLICT",409,{reason:"assistant_active_name_exists"});
      const row=(await client.query<any>(
        `INSERT INTO assistant_access_keys(installation_id,household_id,name,token_hash,scopes,expires_at,creation_source)
         VALUES($1,$2,$3,$4,$5,$6,'cli') RETURNING id,name,last_used_at,expires_at,revoked_at,scopes`,
        [household.installation_id,household.id,input.name.trim(),input.tokenHash,scopes,input.expiresAt],
      )).rows[0]!;
      await client.query(
        `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id,metadata)
         VALUES($1,$2,'system',NULL,'assistant.key_created','assistant_access_key',$3,$4)`,
        [household.installation_id,household.id,row.id,JSON.stringify({name:row.name,scopes:row.scopes,expiresAt:new Date(row.expires_at).toISOString(),source:'cli'})],
      );
      return{householdId:household.id,key:mapKey(row)};
    });
  }

  async revokeKey(actor: AssistantAdminActor, keyId: string) {
    return transaction(async (client) => {
      await liveAdmin(client, actor);
      const current = (
        await client.query<any>(`SELECT * FROM assistant_access_keys WHERE household_id=$1 AND id=$2 FOR UPDATE`, [actor.householdId, keyId])
      ).rows[0];
      if (!current) throw new DomainError("NOT_FOUND", 404);
      const row = current.revoked_at
        ? current
        : (
            await client.query<any>(
              `UPDATE assistant_access_keys SET revoked_at=clock_timestamp(),revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 RETURNING *`,
              [keyId],
            )
          ).rows[0]!;
      if (!current.revoked_at) {
        await client.query(
          `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id)
           VALUES($1,$2,'account',$3,'assistant.key_revoked','assistant_access_key',$4)`,
          [actor.installationId, actor.householdId, actor.accountId, keyId],
        );
      }
      return { key: mapKey(row) };
    });
  }

  people(actor: AssistantPrincipal) {
    return withAuthority(actor, "mcp:people:read", async (client) => {
      const rows = await client.query(`SELECT id,display_name AS "displayName" FROM persons WHERE household_id=$1 ORDER BY display_name,id`, [actor.householdId]);
      return { people: rows.rows };
    });
  }

  displaySetups(actor: AssistantPrincipal) {
    return withAuthority(actor, "mcp:displays:setup:read", async (client) => {
      const rows = await client.query<{ id: string }>(`SELECT id FROM display_setups WHERE household_id=$1 ORDER BY created_at,id`, [actor.householdId]);
      return { setups: await Promise.all(rows.rows.map((row) => setupResponse(client, actor.householdId, row.id))) };
    });
  }

  createDisplaySetup(actor: AssistantPrincipal, input: DisplaySetupInput) {
    return withAuthority(actor, displaySetupWriteScopes, async (client) => {
      await validateSetupSelections(client, actor.householdId, input);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO display_setups(household_id,name,cards,card_order,family_layout_enabled,all_sources,all_sensors,locale,theme)
         VALUES($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7,$8,$9) RETURNING id`,
        [actor.householdId, input.name, JSON.stringify(input.cards), JSON.stringify(input.cardOrder), input.familyLayoutEnabled, input.allSources, input.allSensors, input.locale, input.theme],
      );
      const id = inserted.rows[0]!.id;
      await writeSetupSelections(client, actor.householdId, id, input);
      await assistantAudit(client, actor, "assistant.display_setup_created", "display_setup", id);
      return setupResponse(client, actor.householdId, id);
    });
  }

  updateDisplaySetup(actor: AssistantPrincipal, setupId: string, input: DisplaySetupInput & { expectedRevision: number }) {
    return withAuthority(actor, displaySetupWriteScopes, async (client) => {
      const current = (await client.query<{ revision: number }>(`SELECT revision FROM display_setups WHERE household_id=$1 AND id=$2 FOR UPDATE`, [actor.householdId, setupId])).rows[0];
      if (!current) throw new DomainError("NOT_FOUND", 404);
      if (current.revision !== input.expectedRevision) throw new DomainError("REVISION_CONFLICT", 409, { revision: current.revision });
      await validateSetupSelections(client, actor.householdId, input);
      await client.query(
        `UPDATE display_setups SET name=$3,cards=$4::jsonb,card_order=$5::jsonb,family_layout_enabled=$6,all_sources=$7,all_sensors=$8,locale=$9,theme=$10,revision=revision+1,updated_at=clock_timestamp() WHERE household_id=$1 AND id=$2`,
        [actor.householdId, setupId, input.name, JSON.stringify(input.cards), JSON.stringify(input.cardOrder), input.familyLayoutEnabled, input.allSources, input.allSensors, input.locale, input.theme],
      );
      await writeSetupSelections(client, actor.householdId, setupId, input);
      await assistantAudit(client, actor, "assistant.display_setup_updated", "display_setup", setupId, { revision: current.revision + 1 });
      return setupResponse(client, actor.householdId, setupId);
    });
  }

  displays(actor: AssistantPrincipal) {
    return withAuthority(actor, "mcp:displays:read", async (client) => {
      const rows = await client.query<{ id: string }>(`SELECT id FROM displays WHERE household_id=$1 AND revoked_at IS NULL ORDER BY created_at,id`, [actor.householdId]);
      return { displays: await Promise.all(rows.rows.map((row) => displayResponse(client, actor.householdId, row.id))) };
    });
  }

  updateDisplay(actor: AssistantPrincipal, displayId: string, input: DisplayUpdate) {
    const fields=Object.keys(input),scopes:AssistantScope[]=["mcp:displays:read"];
    if(fields.some((key)=>["name","locale","theme"].includes(key)))scopes.push("mcp:displays:appearance:write");
    if(fields.some((key)=>["setupId","privacyMode","externalItemsEnabled","birthdayMode","personIdsOverride"].includes(key)))scopes.push(...displayLayoutScopes);
    if(fields.some((key)=>["profilePersonIds","birthdayPersonIds"].includes(key)))scopes.push("assistant:display-grants:write");
    return withAuthority(actor,scopes,async (client) => {
      const current = (await client.query(`SELECT id FROM displays WHERE household_id=$1 AND id=$2 AND revoked_at IS NULL FOR UPDATE`, [actor.householdId, displayId])).rows[0];
      if (!current) throw new DomainError("NOT_FOUND", 404);
      if (input.setupId) {
        const setup = await client.query(`SELECT id FROM display_setups WHERE household_id=$1 AND id=$2 FOR SHARE`, [actor.householdId, input.setupId]);
        if (!setup.rowCount) throw new DomainError("NOT_FOUND", 404);
      }
      if (input.personIdsOverride?.length) {
        const people = await client.query(`SELECT id FROM persons WHERE household_id=$1 AND id=ANY($2::uuid[]) FOR SHARE`, [actor.householdId, input.personIdsOverride]);
        if (people.rowCount !== new Set(input.personIdsOverride).size) throw new DomainError("NOT_FOUND", 404);
      }
      await client.query(
        `UPDATE displays SET name=COALESCE($3,name),setup_id=COALESCE($4::uuid,setup_id),
          locale=CASE WHEN $5::boolean THEN $6::text ELSE locale END,theme=CASE WHEN $7::boolean THEN $8::text ELSE theme END,
          privacy_mode=COALESCE($9,privacy_mode),external_items_enabled=COALESCE($10,external_items_enabled),
          birthday_mode=COALESCE($11,birthday_mode),person_ids_override=CASE WHEN $12::boolean THEN $13::uuid[] ELSE person_ids_override END
         WHERE household_id=$1 AND id=$2`,
        [actor.householdId, displayId, input.name ?? null, input.setupId ?? null, Object.hasOwn(input, "locale"), input.locale ?? null, Object.hasOwn(input, "theme"), input.theme ?? null, input.privacyMode ?? null, input.externalItemsEnabled ?? null, input.birthdayMode ?? null, Object.hasOwn(input, "personIdsOverride"), input.personIdsOverride ?? null],
      );
      await updatePersonGrants(client, actor.householdId, displayId, input.profilePersonIds, input.birthdayPersonIds);
      await assistantAudit(client, actor, "assistant.display_updated", "display", displayId, { fields: Object.keys(input).sort() });
      return displayResponse(client, actor.householdId, displayId);
    });
  }

  updatePlanGrant(actor: AssistantPrincipal, displayId: string, input: { expectedRevision: number; summaryRead: boolean; originalRead: boolean }) {
    return withAuthority(actor, displayGrantWriteScopes, async (client) => {
      const current = (await client.query<{ revision: number }>(`SELECT revision FROM display_plan_grants WHERE household_id=$1 AND display_id=$2 FOR UPDATE`, [actor.householdId, displayId])).rows[0];
      if (!current) throw new DomainError("NOT_FOUND", 404);
      if (current.revision !== input.expectedRevision) throw new DomainError("REVISION_CONFLICT", 409, { revision: current.revision });
      const row = (await client.query<any>(`UPDATE display_plan_grants SET summary_read=$3,original_read=$4,revision=revision+1,updated_at=clock_timestamp() WHERE household_id=$1 AND display_id=$2 RETURNING summary_read,original_read,revision`, [actor.householdId, displayId, input.summaryRead, input.originalRead])).rows[0]!;
      await assistantAudit(client, actor, "assistant.display_plan_grant_updated", "display", displayId, { summaryRead: row.summary_read, originalRead: row.original_read, revision: row.revision });
      return { summaryRead: row.summary_read, originalRead: row.original_read, revision: row.revision };
    });
  }

  boardReadGrants(actor: AssistantPrincipal, displayId: string) {
    return withAuthority(actor, "mcp:displays:read", async (client) => {
      const row = (await client.query<any>(`SELECT grocery_read,dinner_read,revision FROM display_board_read_grants WHERE household_id=$1 AND display_id=$2`, [actor.householdId, displayId])).rows[0];
      if (!row) throw new DomainError("NOT_FOUND", 404);
      return { groceryRead: row.grocery_read, dinnerRead: row.dinner_read, revision: row.revision };
    });
  }

  updateBoardReadGrants(actor: AssistantPrincipal, displayId: string, input: { expectedRevision: number; groceryRead: boolean; dinnerRead: boolean }) {
    return withAuthority(actor, displayGrantWriteScopes, async (client) => {
      const current = (await client.query<{ revision: number }>(`SELECT revision FROM display_board_read_grants WHERE household_id=$1 AND display_id=$2 FOR UPDATE`, [actor.householdId, displayId])).rows[0];
      if (!current) throw new DomainError("NOT_FOUND", 404);
      if (current.revision !== input.expectedRevision) throw new DomainError("REVISION_CONFLICT", 409, { revision: current.revision });
      const row = (await client.query<any>(`UPDATE display_board_read_grants SET grocery_read=$3,dinner_read=$4,revision=revision+1,updated_at=clock_timestamp() WHERE household_id=$1 AND display_id=$2 RETURNING grocery_read,dinner_read,revision`, [actor.householdId, displayId, input.groceryRead, input.dinnerRead])).rows[0]!;
      await assistantAudit(client, actor, "assistant.display_board_read_grants_updated", "display", displayId, { groceryRead: row.grocery_read, dinnerRead: row.dinner_read, revision: row.revision });
      return { groceryRead: row.grocery_read, dinnerRead: row.dinner_read, revision: row.revision };
    });
  }

  planKinds(actor: AssistantPrincipal) {
    return withAuthority(actor, "assistant:plan-kinds:read", async (client) => {
      const rows = await client.query(`SELECT id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision FROM plan_kinds WHERE household_id=$1 ORDER BY builtin DESC,key`, [actor.householdId]);
      return { kinds: rows.rows };
    });
  }

  updatePlanKind(actor: AssistantPrincipal, kindId: string, input: { expectedRevision: number; nameNb: string; nameEn: string; retentionMonths: number | null }) {
    return withAuthority(actor, ["assistant:plan-kinds:read", "assistant:plan-kinds:write"], async (client) => {
      const row = (await client.query<any>(
        `UPDATE plan_kinds SET name_nb=$3,name_en=$4,retention_months=$5,revision=revision+1,updated_at=clock_timestamp()
         WHERE household_id=$1 AND id=$2 AND revision=$6
         RETURNING id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision`,
        [actor.householdId, kindId, input.nameNb, input.nameEn, input.retentionMonths, input.expectedRevision],
      )).rows[0];
      if (!row) {
        const current = (await client.query<{ revision: number }>(`SELECT revision FROM plan_kinds WHERE household_id=$1 AND id=$2`, [actor.householdId, kindId])).rows[0];
        if (!current) throw new DomainError("NOT_FOUND", 404);
        throw new DomainError("REVISION_CONFLICT", 409, { revision: current.revision });
      }
      // Deliberately prospective: existing plans keep their retention_until.
      await assistantAudit(client, actor, "assistant.plan_kind_updated", "plan_kind", kindId, { revision: row.revision, retentionMonths: row.retentionMonths });
      return { kind: row };
    });
  }

  operationalStatus(actor: AssistantPrincipal) {
    return withAuthority(actor, "assistant:operations:read", async (client) => {
      const rows = await client.query<any>(
        `SELECT id,provider,bridge_kind,state,last_sync_started_at,last_sync_succeeded_at,next_sync_at,last_error_code,last_sync_error_at,last_sync_error_details
         FROM calendar_connections WHERE household_id=$1 AND disconnected_at IS NULL ORDER BY created_at,id`,
        [actor.householdId],
      );
      return {
        connections: rows.rows.map((row) => ({
          id: row.id,
          provider: row.provider,
          bridgeKind: row.bridge_kind,
          state: row.state,
          lastSyncStartedAt: row.last_sync_started_at ? new Date(row.last_sync_started_at).toISOString() : null,
          lastSyncSucceededAt: row.last_sync_succeeded_at ? new Date(row.last_sync_succeeded_at).toISOString() : null,
          nextSyncAt: row.next_sync_at ? new Date(row.next_sync_at).toISOString() : null,
          error: row.last_error_code
            ? { ...safeCalendarError(row.last_error_code, row.last_sync_error_details)!, at: row.last_sync_error_at ? new Date(row.last_sync_error_at).toISOString() : null }
            : null,
        })),
      };
    });
  }
}

export const assistantAccessService = new AssistantAccessService();
