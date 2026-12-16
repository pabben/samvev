import { createHash, randomUUID } from "node:crypto";
import { DomainError, opaqueToken, tokenHash } from "@samvev/core";
import { PLAN_PDF_MAX_BYTES } from "@samvev/contracts";
import type { DbClient } from "../db.ts";
import { pool, transaction } from "../db.ts";
import { localDateInTimezone } from "../people/domain.ts";
import { extractPlanPdf } from "./pdf-extractor.ts";
import { lockAssistantAuthority, type AssistantPrincipal } from "../assistant-access/service.ts";

export type PlanMemberActor = {
  accountId: string;
  sessionId: string;
  installationId: string;
  membershipId: string;
  householdId: string;
  personId: string;
  capabilities: string[];
};
export type PlanDisplayActor = {
  id: string;
  householdId: string;
  setupId: string;
  privacyMode: boolean;
  cards: string[];
  selectedPersonIds: string[];
  profilePersonIds: string[];
  credentialHash: string;
};
type CredentialUploadActor = { kind: "credential"; id: string; householdId: string; tokenHash: string };
export type PlanAssistantActor = { kind: "assistant" } & AssistantPrincipal;
type UploadActor = CredentialUploadActor | ({ kind: "member" } & PlanMemberActor) | PlanAssistantActor;
type Reminder = { date: string; label: string; time?: string; place?: string };

function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function isoWeek(date: string): {
  year: number;
  week: number;
  from: string;
  to: string;
} {
  const original = new Date(`${date}T12:00:00Z`),
    isoDay = original.getUTCDay() || 7,
    thursday = new Date(original);
  thursday.setUTCDate(original.getUTCDate() + 4 - isoDay);
  const year = thursday.getUTCFullYear(),
    yearStart = new Date(Date.UTC(year, 0, 1, 12)),
    week = Math.ceil(
      ((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
    ),
    from = addDays(date, 1 - isoDay);
  return { year, week, from, to: addDays(from, 6) };
}
function validDate(
  year: number,
  month: number,
  day: number,
): string | undefined {
  const value = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  )
    return undefined;
  return value.toISOString().slice(0, 10);
}
function datesInText(text: string, reference: string): string[] {
  const values: string[] = [];
  for (const match of text.matchAll(
    /\b(20\d{2})[-./](0?[1-9]|1[0-2])[-./]([0-2]?\d|3[01])\b/g,
  )) {
    const value = validDate(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    );
    if (value) values.push(value);
  }
  for (const match of text.matchAll(
    /\b([0-2]?\d|3[01])[.]\s*(0?[1-9]|1[0-2])(?:[.]\s*(20\d{2}))?\b/g,
  )) {
    const day = Number(match[1]),
      month = Number(match[2]);
    if (match[3]) {
      const value = validDate(Number(match[3]), month, day);
      if (value) values.push(value);
      continue;
    }
    const referenceDate = new Date(`${reference}T12:00:00Z`),
      candidates = [-1, 0, 1]
        .map((offset) =>
          validDate(referenceDate.getUTCFullYear() + offset, month, day),
        )
        .filter((value): value is string => Boolean(value))
        .sort(
          (a, b) =>
            Math.abs(
              new Date(`${a}T12:00:00Z`).getTime() - referenceDate.getTime(),
            ) -
            Math.abs(
              new Date(`${b}T12:00:00Z`).getTime() - referenceDate.getTime(),
            ),
        );
    if (candidates[0]) values.push(candidates[0]);
  }
  return [...new Set(values)].sort();
}
export function derivePlanPeriod(text: string, today: string) {
  const week =
    /\b(?:uke|week)\s*(?:nr\.?\s*)?(\d{1,2})(?:\s*[-/,]\s*(20\d{2}))?/i.exec(
      text,
    );
  if (week) {
    const number = Number(week[1]),
      year = Number(week[2] ?? isoWeek(today).year);
    if (number >= 1 && number <= 53) {
      const jan4 = new Date(Date.UTC(year, 0, 4, 12)),
        monday = new Date(jan4);
      monday.setUTCDate(
        jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (number - 1) * 7,
      );
      const from = monday.toISOString().slice(0, 10);
      return {
        from,
        to: addDays(from, 6),
        week: number,
        source: "document" as const,
      };
    }
  }
  const dates = datesInText(text, today);
  if (dates.length) {
    return {
      from: dates[0]!,
      to: dates.at(-1)!,
      week: isoWeek(dates[0]!).week,
      source: "document" as const,
    };
  }
  return { ...isoWeek(today), source: "fallback" as const };
}
const weekdays: [RegExp, number][] = [
  [/\b(?:mandag|monday)\b/i, 0],
  [/\b(?:tirsdag|tuesday)\b/i, 1],
  [/\b(?:onsdag|wednesday)\b/i, 2],
  [/\b(?:torsdag|thursday)\b/i, 3],
  [/\b(?:fredag|friday)\b/i, 4],
  [/\b(?:lørdag|saturday)\b/i, 5],
  [/\b(?:søndag|sunday)\b/i, 6],
];
function weekdayWithinPeriod(
  from: string,
  to: string,
  weekday: number,
): string | undefined {
  for (
    let date = from, count = 0;
    date <= to && count < 370;
    date = addDays(date, 1), count++
  )
    if ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7 === weekday)
      return date;
  return undefined;
}
export function interpretPlanText(
  text: string,
  period: {
    from: string;
    to: string;
    week: number;
    source: "document" | "fallback";
  },
): { summary: string; reminders: Reminder[] } {
  const lines = text
    .split(/\n|(?<=[!?])\s+|\.\s+(?=[A-ZÆØÅ])/)
    .map((value) => value.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 500);
  const reminders: Reminder[] = [];
  for (const line of lines) {
    const explicit = datesInText(line, period.from).find(
        (date) => date >= period.from && date <= period.to,
      ),
      day = weekdays.find(([pattern]) => pattern.test(line)),
      date =
        explicit ??
        (day ? weekdayWithinPeriod(period.from, period.to, day[1]) : undefined);
    if (!date) continue;
    const time = [
      ...line.matchAll(/\b([01]?\d|2[0-3])([:.])([0-5]\d)\b/g),
    ].find(
      (match) =>
        match[2] === ":" || line[(match.index ?? 0) + match[0].length] !== ".",
    );
    const place = /(?:sted|place)\s*:\s*([^,.;]{2,80})/i
      .exec(line)?.[1]
      ?.trim();
    reminders.push({
      date,
      label: line.slice(0, 240),
      ...(time ? { time: `${time[1]!.padStart(2, "0")}:${time[3]}` } : {}),
      ...(place ? { place } : {}),
    });
    if (reminders.length >= 100) break;
  }
  const summary = lines.slice(0, 4).join(" ").slice(0, 1000) || "Original PDF";
  return { summary, reminders };
}
function canManage(actor: PlanMemberActor) {
  return actor.capabilities.includes("household.manage");
}
async function liveMember(
  client: DbClient,
  actor: PlanMemberActor,
  capability?: string,
) {
  const row = (
    await client.query<{ capabilities: string[] }>(
      `SELECT membership.capabilities FROM memberships membership JOIN accounts account ON account.id=membership.account_id JOIN sessions session ON session.account_id=account.id WHERE membership.id=$1 AND membership.household_id=$2 AND membership.account_id=$3 AND session.id=$4 AND session.revoked_at IS NULL AND session.expires_at>clock_timestamp() AND account.disabled_at IS NULL FOR SHARE OF membership,account,session`,
      [actor.membershipId, actor.householdId, actor.accountId, actor.sessionId],
    )
  ).rows[0];
  if (!row) throw new DomainError("UNAUTHENTICATED", 401);
  const required =
    capability ?? (canManage(actor) ? "household.manage" : "household.view");
  if (!row.capabilities.includes(required))
    throw new DomainError("FORBIDDEN", 403);
  return row;
}
function planAccessSql(actor: PlanMemberActor, alias = "plan") {
  return `($2::boolean OR ${alias}.subject_person_id IS NULL OR ${alias}.subject_person_id=$3)`;
}
function dateFilter(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(new Date(`${value}T12:00:00Z`).getTime())
  )
    throw new DomainError("VALIDATION_FAILED", 400, {
      reason: "plan_date_invalid",
    });
  return value;
}
function decodeCursor(value: unknown): { at: string; id: string } | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 512)
    throw new DomainError("VALIDATION_FAILED", 400, {
      reason: "plan_cursor_invalid",
    });
  try {
    const parsed = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as { at?: unknown; id?: unknown };
    if (
      typeof parsed.at !== "string" ||
      typeof parsed.id !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T/.test(parsed.at) ||
      !/^[0-9a-f-]{36}$/i.test(parsed.id)
    )
      throw new Error();
    return { at: parsed.at, id: parsed.id };
  } catch {
    throw new DomainError("VALIDATION_FAILED", 400, {
      reason: "plan_cursor_invalid",
    });
  }
}
function mapPlan(row: any, locale: "en" | "nb" = "nb", originalUrl?: string) {
  return {
    id: row.id,
    revision: row.revision ?? 1,
    title: row.title ?? (locale === "nb" ? row.name_nb : row.name_en),
    kind: {
      id: row.kind_id,
      key: row.kind_key,
      name: locale === "nb" ? row.name_nb : row.name_en,
      nameNb: row.name_nb,
      nameEn: row.name_en,
      builtin: row.builtin,
    },
    subject: row.subject_person_id
      ? {
          scope: "person",
          personId: row.subject_person_id,
          displayName: row.subject_name,
        }
      : { scope: "household" },
    status: row.status,
    current: row.current,
    period: row.period_start
      ? {
          from: String(row.period_start).slice(0, 10),
          to: String(row.period_end).slice(0, 10),
          weekNumber: row.period_week,
          source: row.period_source,
        }
      : null,
    summary: row.summary,
    reminders: row.reminders ?? [],
    originalAvailable: Boolean(row.original_available ?? true),
    ...(originalUrl ? { originalUrl } : {}),
    failureCode: row.failure_code,
    createdAt: new Date(row.created_at).toISOString(),
    processedAt: row.processed_at
      ? new Date(row.processed_at).toISOString()
      : null,
    retentionUntil: row.retention_until
      ? String(row.retention_until).slice(0, 10)
      : null,
  };
}
const projectionColumns = `plan.id,plan.revision,plan.subject_person_id,person.display_name AS subject_name,plan.kind_id,kind.key AS kind_key,kind.name_nb,kind.name_en,kind.builtin,plan.title,plan.status,plan.failure_code,plan.summary,plan.reminders,plan.period_start,plan.period_end,plan.period_week,plan.period_source,plan.current,plan.created_at,plan.processed_at,plan.retention_until`;

export class PlanInboxService {
  async authenticate(authorization: unknown): Promise<CredentialUploadActor> {
    const match =
      typeof authorization === "string"
        ? /^Bearer ([A-Za-z0-9_-]{32,256})$/.exec(authorization)
        : null;
    if (!match) throw new DomainError("UNAUTHENTICATED", 401);
    const hash = tokenHash(match[1]!);
    const row = (
      await pool.query<{ id: string; household_id: string }>(
        `SELECT id,household_id FROM plan_upload_credentials WHERE token_hash=$1 AND revoked_at IS NULL`,
        [hash],
      )
    ).rows[0];
    if (!row) throw new DomainError("UNAUTHENTICATED", 401);
    return { kind: "credential", id: row.id, householdId: row.household_id, tokenHash: hash };
  }
  async upload(
    actor: UploadActor,
    input: {
      pdf: Buffer;
      subject: string;
      kind: string;
      title?: string;
      locale: "en" | "nb";
    },
  ) {
    if (input.pdf.length > PLAN_PDF_MAX_BYTES)
      throw new DomainError("BAD_REQUEST", 413, {
        reason: "plan_file_too_large",
        maxBytes: PLAN_PDF_MAX_BYTES,
      });
    if (input.pdf.subarray(0, 5).toString("ascii") !== "%PDF-")
      throw new DomainError("VALIDATION_FAILED", 422, {
        reason: "plan_pdf_invalid",
      });
    const title = input.title?.trim() || undefined;
    if (title && title.length > 160)
      throw new DomainError("VALIDATION_FAILED", 400, {
        reason: "plan_title_invalid",
      });
    const sha = createHash("sha256").update(input.pdf).digest("hex");
    return transaction(async (client) => {
      if (actor.kind === "credential") {
        const credential = (
          await client.query<{ id: string }>(
            `SELECT id FROM plan_upload_credentials WHERE id=$1 AND household_id=$2 AND token_hash=$3 AND revoked_at IS NULL FOR UPDATE`,
            [actor.id, actor.householdId, actor.tokenHash],
          )
        ).rows[0];
        if (!credential) throw new DomainError("UNAUTHENTICATED", 401);
      } else if(actor.kind === "member") {
        // Management paths lock the installation before actor rows. Keep the
        // same parent-to-actor order before the audit insert takes FK locks.
        await client.query(
          "SELECT id FROM installations WHERE id=$1 FOR KEY SHARE",
          [actor.installationId],
        );
        const member = (
          await client.query<{ id: string }>(
            `SELECT membership.id FROM sessions session
             JOIN accounts account ON account.id=session.account_id
             JOIN memberships membership ON membership.account_id=account.id AND membership.household_id=$2
             WHERE session.id=$1 AND session.account_id=$3 AND session.revoked_at IS NULL
               AND session.expires_at>clock_timestamp() AND account.disabled_at IS NULL
               AND membership.id=$4 AND membership.capabilities ? 'household.manage'
             FOR UPDATE OF session,account,membership`,
            [actor.sessionId, actor.householdId, actor.accountId, actor.membershipId],
          )
        ).rows[0];
        if (!member) throw new DomainError("FORBIDDEN", 403);
      } else await lockAssistantAuthority(client,actor,"assistant:plans:upload");
      const usage = (
        await client.query<{ stored_bytes: string; max_bytes: string }>(
          `SELECT stored_bytes::text,max_bytes::text FROM plan_household_usage WHERE household_id=$1 FOR UPDATE`,
          [actor.householdId],
        )
      ).rows[0];
      const subject = input.subject === "household" ? null : input.subject;
      if (subject && !/^[0-9a-f-]{36}$/i.test(subject))
        throw new DomainError("VALIDATION_FAILED", 400, {
          reason: "plan_subject_invalid",
        });
      const subjectName = subject
        ? (
            await client.query<{ display_name: string }>(
              `SELECT display_name FROM persons WHERE household_id=$1 AND id=$2`,
              [actor.householdId, subject],
            )
          ).rows[0]?.display_name
        : input.locale === "nb"
          ? "husstanden"
          : "the household";
      if (!subjectName) throw new DomainError("NOT_FOUND", 404);
      const kindSelector =
        {
          ukeplan: "weekly",
          trening: "training",
          kamp: "match",
          annet: "other",
        }[input.kind] ?? input.kind;
      const kind = (
        await client.query<{ id: string; key:string; name_nb: string; name_en: string }>(
          `SELECT id,key,name_nb,name_en FROM plan_kinds WHERE household_id=$1 AND (id::text=$2 OR key=$2)`,
          [actor.householdId, kindSelector],
        )
      ).rows[0];
      if (!kind)
        throw new DomainError("NOT_FOUND", 404, {
          reason: "plan_kind_not_found",
        });
      const existing = (
        await client.query<{
          id: string;
          subject_person_id: string | null;
          kind_id: string;
          status: string;
          period_week: number | null;
          created_at:Date;
        }>(
          `SELECT id,subject_person_id,kind_id,status,period_week,created_at FROM plans WHERE household_id=$1 AND content_sha256=$2 FOR UPDATE`,
          [actor.householdId, sha],
        )
      ).rows[0];
      if (existing) {
        if (
          existing.subject_person_id !== subject ||
          existing.kind_id !== kind.id
        )
          throw new DomainError("CONFLICT", 409, {
            reason: "plan_file_already_used",
          });
        const name = input.locale === "nb" ? kind.name_nb : kind.name_en,
          period = existing.period_week
            ? input.locale === "nb"
              ? ` (uke ${existing.period_week})`
              : ` (week ${existing.period_week})`
            : "",
          message =
            input.locale === "nb"
              ? `${name} for ${subjectName} er allerede lagret${period}`
              : `${name} for ${subjectName} is already saved${period}`;
        return {
          created: false,
          response: {
            ok: true,
            melding: message,
            message,
            planId: existing.id,
            duplicate: true,
            status: existing.status,
            ...(actor.kind === "assistant" ? {kindId:kind.id,kindKey:kind.key,subjectPersonId:subject,receivedAt:existing.created_at.toISOString()} : {}),
          },
        };
      }
      if (
        !usage ||
        BigInt(usage.stored_bytes) + BigInt(input.pdf.length) >
          BigInt(usage.max_bytes)
      )
        throw new DomainError("BAD_REQUEST", 413, {
          reason: "plan_household_quota_exceeded",
          maxBytes: Number(usage?.max_bytes ?? 1073741824),
          storedBytes: Number(usage?.stored_bytes ?? 0),
        });
      const inserted = (
        await client.query<{ id: string;created_at:Date }>(
          `INSERT INTO plans(household_id,subject_person_id,kind_id,title,content_sha256,original_pdf,uploaded_by_credential_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,created_at`,
          [
            actor.householdId,
            subject,
            kind.id,
            title ?? null,
            sha,
            input.pdf,
            actor.kind === "credential" ? actor.id : null,
          ],
        )
      ).rows[0]!;
      if (actor.kind === "credential") {
        await client.query(
          `UPDATE plan_upload_credentials SET last_used_at=clock_timestamp() WHERE id=$1`,
          [actor.id],
        );
      } else if(actor.kind === "member") {
        await client.query(
          `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id,metadata)
           VALUES($1,$2,'account',$3,'plan.uploaded','plan',$4,$5)`,
          [actor.installationId, actor.householdId, actor.accountId, inserted.id, JSON.stringify({membershipId:actor.membershipId})],
        );
      } else {
        await client.query(
          `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id)
           VALUES($1,$2,'assistant',$3,'plan.uploaded','plan',$4)`,
          [actor.installationId,actor.householdId,actor.id,inserted.id],
        );
      }
      const name = input.locale === "nb" ? kind.name_nb : kind.name_en,
        message =
          input.locale === "nb"
            ? `${name} for ${subjectName} lagret. Tolkes lokalt nå.`
            : `${name} for ${subjectName} saved. Processing locally now.`;
      return {
        created: true,
        response: {
          ok: true,
          melding: message,
          message,
          planId: inserted.id,
          duplicate: false,
          status: "pending",
          ...(actor.kind === "assistant" ? { kindId:kind.id,kindKey:kind.key,subjectPersonId:subject,receivedAt:inserted.created_at.toISOString() } : {}),
        },
      };
    });
  }
  async admin(actor: PlanMemberActor) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    await liveMember(pool, actor, "household.manage");
    const [kinds, keys, people] = await Promise.all([
      pool.query(
        `SELECT id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision FROM plan_kinds WHERE household_id=$1 ORDER BY builtin DESC,key`,
        [actor.householdId],
      ),
      pool.query(
        `SELECT id,name,revision,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt" FROM plan_upload_credentials WHERE household_id=$1 ORDER BY created_at,id`,
        [actor.householdId],
      ),
      pool.query(
        `SELECT id,display_name AS "displayName" FROM persons WHERE household_id=$1 ORDER BY display_name,id`,
        [actor.householdId],
      ),
    ]);
    return {
      kinds: kinds.rows,
      uploadCredentials: keys.rows,
      people: people.rows,
    };
  }
  async createCredential(actor: PlanMemberActor, name: string) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    const token = opaqueToken();
    return transaction(async (client) => {
      await liveMember(client, actor, "household.manage");
      const row = (
        await client.query(
          `INSERT INTO plan_upload_credentials(household_id,name,token_hash,created_by_account_id) VALUES($1,$2,$3,$4) RETURNING id,name,revision,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt"`,
          [actor.householdId, name, tokenHash(token), actor.accountId],
        )
      ).rows[0];
      await client.query(
        `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id) VALUES($1,$2,'account',$3,'plan.upload_credential_created','plan_upload_credential',$4)`,
        [
          actor.installationId,
          actor.householdId,
          actor.accountId,
          (row as any).id,
        ],
      );
      return { credential: row, token };
    });
  }
  async revokeCredential(actor: PlanMemberActor, id: string, revision: number) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    return transaction(async (client) => {
      await liveMember(client, actor);
      const row = (
        await client.query(
          `UPDATE plan_upload_credentials SET revoked_at=clock_timestamp(),revision=revision+1 WHERE id=$1 AND household_id=$2 AND revision=$3 AND revoked_at IS NULL RETURNING id,name,revision,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt"`,
          [id, actor.householdId, revision],
        )
      ).rows[0];
      if (!row) throw new DomainError("REVISION_CONFLICT", 409);
      await client.query(
        `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id) VALUES($1,$2,'account',$3,'plan.upload_credential_revoked','plan_upload_credential',$4)`,
        [actor.installationId, actor.householdId, actor.accountId, id],
      );
      return { credential: row };
    });
  }
  async createKind(
    actor: PlanMemberActor,
    input: {
      key: string;
      nameNb: string;
      nameEn: string;
      retentionMonths: number | null;
    },
  ) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    return transaction(async (client) => {
      await liveMember(client, actor);
      if (["ukeplan", "trening", "kamp", "annet"].includes(input.key))
        throw new DomainError("VALIDATION_FAILED", 400, {
          reason: "plan_kind_key_reserved",
        });
      const row = (
        await client.query(
          `INSERT INTO plan_kinds(household_id,key,name_nb,name_en,retention_months) VALUES($1,$2,$3,$4,$5) RETURNING id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision`,
          [
            actor.householdId,
            input.key,
            input.nameNb,
            input.nameEn,
            input.retentionMonths,
          ],
        )
      ).rows[0];
      return { kind: row };
    });
  }
  async updateKind(
    actor: PlanMemberActor,
    id: string,
    input: {
      expectedRevision: number;
      nameNb: string;
      nameEn: string;
      retentionMonths: number | null;
    },
  ) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    return transaction(async (client) => {
      await liveMember(client, actor);
      const row = (
        await client.query(
          `UPDATE plan_kinds SET name_nb=$3,name_en=$4,retention_months=$5,revision=revision+1,updated_at=clock_timestamp() WHERE household_id=$1 AND id=$2 AND revision=$6 RETURNING id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision`,
          [
            actor.householdId,
            id,
            input.nameNb,
            input.nameEn,
            input.retentionMonths,
            input.expectedRevision,
          ],
        )
      ).rows[0];
      if (!row) throw new DomainError("REVISION_CONFLICT", 409);
      await client.query(
        `UPDATE plans SET retention_until=CASE WHEN $3::int IS NULL THEN NULL WHEN period_end IS NULL THEN NULL ELSE (period_end+make_interval(months=>$3))::date END,updated_at=clock_timestamp(),revision=revision+1 WHERE household_id=$1 AND kind_id=$2`,
        [actor.householdId, id, input.retentionMonths],
      );
      return { kind: row };
    });
  }
  async list(
    actor: PlanMemberActor,
    query: Record<string, unknown>,
    locale: "en" | "nb",
  ) {
    await liveMember(pool, actor);
    const limit = 50,
      values: any[] = [actor.householdId, canManage(actor), actor.personId];
    let where = `plan.household_id=$1 AND ${planAccessSql(actor)} AND (plan.retention_until IS NULL OR plan.retention_until>=current_date)`;
    if (query.subject !== undefined) {
      if (query.subject === "household")
        where += " AND plan.subject_person_id IS NULL";
      else if (
        typeof query.subject === "string" &&
        /^[0-9a-f-]{36}$/i.test(query.subject)
      ) {
        values.push(query.subject);
        where += ` AND plan.subject_person_id=$${values.length}`;
      } else
        throw new DomainError("VALIDATION_FAILED", 400, {
          reason: "plan_subject_invalid",
        });
    }
    if (query.kind !== undefined) {
      if (typeof query.kind !== "string" || query.kind.length > 80)
        throw new DomainError("VALIDATION_FAILED", 400, {
          reason: "plan_kind_invalid",
        });
      values.push(query.kind);
      where += ` AND (kind.id::text=$${values.length} OR kind.key=$${values.length})`;
    }
    if (query.status !== undefined) {
      if (
        typeof query.status !== "string" ||
        !["pending", "processing", "ready", "failed"].includes(query.status)
      )
        throw new DomainError("VALIDATION_FAILED", 400, {
          reason: "plan_status_invalid",
        });
      values.push(query.status);
      where += ` AND plan.status=$${values.length}`;
    }
    const from = dateFilter(query.from),
      to = dateFilter(query.to);
    if (from) {
      values.push(from);
      where += ` AND plan.period_end>=$${values.length}::date`;
    }
    if (to) {
      values.push(to);
      where += ` AND plan.period_start<=$${values.length}::date`;
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      values.push(cursor.at, cursor.id);
      where += ` AND (plan.created_at,plan.id)<($${values.length - 1}::timestamptz,$${values.length}::uuid)`;
    }
    values.push(limit + 1);
    const rows = (
        await pool.query(
          `SELECT ${projectionColumns} FROM plans plan JOIN plan_kinds kind ON kind.id=plan.kind_id AND kind.household_id=plan.household_id LEFT JOIN persons person ON person.id=plan.subject_person_id AND person.household_id=plan.household_id WHERE ${where} ORDER BY plan.created_at DESC,plan.id DESC LIMIT $${values.length}`,
          values,
        )
      ).rows,
      visible = rows.slice(0, limit);
    const kinds = (
        await pool.query(
          `SELECT id,key,name_nb AS "nameNb",name_en AS "nameEn",builtin,retention_months AS "retentionMonths",revision FROM plan_kinds WHERE household_id=$1 ORDER BY builtin DESC,key`,
          [actor.householdId],
        )
      ).rows,
      last = visible.at(-1);
    return {
      plans: visible.map((row) =>
        mapPlan(
          row,
          locale,
          `/api/v1/households/${actor.householdId}/plans/${row.id}/original`,
        ),
      ),
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(
              JSON.stringify({
                at: new Date(last.created_at).toISOString(),
                id: last.id,
              }),
              "utf8",
            ).toString("base64url")
          : null,
      kinds,
    };
  }
  async get(actor: PlanMemberActor, id: string, locale: "en" | "nb") {
    await liveMember(pool, actor);
    const row = (
      await pool.query(
        `SELECT ${projectionColumns} FROM plans plan JOIN plan_kinds kind ON kind.id=plan.kind_id AND kind.household_id=plan.household_id LEFT JOIN persons person ON person.id=plan.subject_person_id AND person.household_id=plan.household_id WHERE plan.household_id=$1 AND plan.id=$4 AND ${planAccessSql(actor)} AND (plan.retention_until IS NULL OR plan.retention_until>=current_date)`,
        [actor.householdId, canManage(actor), actor.personId, id],
      )
    ).rows[0];
    if (!row) throw new DomainError("NOT_FOUND", 404);
    return {
      plan: mapPlan(
        row,
        locale,
        `/api/v1/households/${actor.householdId}/plans/${row.id}/original`,
      ),
    };
  }
  async originalMember(actor: PlanMemberActor, id: string) {
    return transaction(async (client) => {
      await liveMember(client, actor);
      const row = (
        await client.query<{ original_pdf: Buffer; content_sha256: string }>(
          `SELECT plan.original_pdf,plan.content_sha256 FROM plans plan WHERE plan.household_id=$1 AND plan.id=$4 AND ${planAccessSql(actor)} AND (plan.retention_until IS NULL OR plan.retention_until>=current_date) FOR SHARE`,
          [actor.householdId, canManage(actor), actor.personId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError("NOT_FOUND", 404);
      await liveMember(client, actor);
      return { bytes: row.original_pdf, etag: `"plan-${row.content_sha256}"` };
    });
  }
  async remove(actor: PlanMemberActor, id: string, expectedRevision: number) {
    if (!canManage(actor)) throw new DomainError("FORBIDDEN", 403);
    return transaction(async (client) => {
      await liveMember(client, actor);
      const current = (
        await client.query<{
          subject_person_id: string | null;
          kind_id: string;
          period_start: string | null;
          period_end: string | null;
          current: boolean;
        }>(
          `SELECT subject_person_id,kind_id,period_start::text,period_end::text,current FROM plans WHERE household_id=$1 AND id=$2 AND revision=$3 FOR UPDATE`,
          [actor.householdId, id, expectedRevision],
        )
      ).rows[0];
      if (!current) {
        const exists = await client.query(
          `SELECT 1 FROM plans WHERE household_id=$1 AND id=$2`,
          [actor.householdId, id],
        );
        if (exists.rowCount) throw new DomainError("REVISION_CONFLICT", 409);
        throw new DomainError("NOT_FOUND", 404);
      }
      await client.query(`DELETE FROM plans WHERE household_id=$1 AND id=$2`, [
        actor.householdId,
        id,
      ]);
      let restoredPlanId: string | null = null;
      if (current.current && current.period_start && current.period_end) {
        const restored = (
          await client.query<{ id: string }>(
            `UPDATE plans SET current=true,replaced_by_id=NULL,revision=revision+1,updated_at=clock_timestamp() WHERE id=(SELECT id FROM plans WHERE household_id=$1 AND kind_id=$2 AND subject_person_id IS NOT DISTINCT FROM $3 AND period_start=$4::date AND period_end=$5::date AND NOT current AND (retention_until IS NULL OR retention_until>=current_date) ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE) RETURNING id`,
            [
              actor.householdId,
              current.kind_id,
              current.subject_person_id,
              current.period_start,
              current.period_end,
            ],
          )
        ).rows[0];
        restoredPlanId = restored?.id ?? null;
      }
      await client.query(
        `INSERT INTO audit_events(installation_id,household_id,actor_type,actor_id,action,subject_type,subject_id,metadata) VALUES($1,$2,'account',$3,'plan.deleted','plan',$4,$5)`,
        [
          actor.installationId,
          actor.householdId,
          actor.accountId,
          id,
          JSON.stringify({ restoredPlanId }),
        ],
      );
      return { planId: id, deleted: true, restoredPlanId };
    });
  }
  async displayProjection(
    actor: PlanDisplayActor,
    locale: "en" | "nb",
    previewTag?: string,
  ) {
    const todayRow = (
      await pool.query<{ timezone: string }>(
        `SELECT timezone FROM households WHERE id=$1`,
        [actor.householdId],
      )
    ).rows[0];
    const today = localDateInTimezone(new Date(), todayRow?.timezone ?? "UTC"),
      tomorrow = addDays(today, 1);
    if (actor.privacyMode || !actor.cards.includes("plans"))
      return {
        householdDate: today,
        nextHouseholdDate: tomorrow,
        items: [],
        originalsAllowed: false,
        ...(previewTag ? { selectionTag: previewTag } : {}),
      };
    const grant = (
      await pool.query<{ summary_read: boolean; original_read: boolean }>(
        `SELECT grant_row.summary_read,grant_row.original_read FROM display_plan_grants grant_row JOIN displays display ON display.id=grant_row.display_id AND display.household_id=grant_row.household_id WHERE grant_row.household_id=$1 AND grant_row.display_id=$2 AND display.credential_hash=$3 AND display.revoked_at IS NULL AND display.credential_expires_at>clock_timestamp() AND display.privacy_mode=false`,
        [actor.householdId, actor.id, actor.credentialHash],
      )
    ).rows[0];
    if (!grant?.summary_read)
      return {
        householdDate: today,
        nextHouseholdDate: tomorrow,
        items: [],
        originalsAllowed: false,
        ...(previewTag ? { selectionTag: previewTag } : {}),
      };
    const permittedPeople = actor.selectedPersonIds.filter((id) =>
      actor.profilePersonIds.includes(id),
    );
    const rows = (
      await pool.query(
        `SELECT ${projectionColumns},$5::boolean AS original_available FROM plans plan JOIN plan_kinds kind ON kind.id=plan.kind_id AND kind.household_id=plan.household_id LEFT JOIN persons person ON person.id=plan.subject_person_id AND person.household_id=plan.household_id WHERE plan.household_id=$1 AND plan.current AND (plan.retention_until IS NULL OR plan.retention_until>=current_date) AND plan.period_start<=($4::date+1) AND plan.period_end>=$4::date AND (plan.subject_person_id IS NULL OR plan.subject_person_id=ANY($3::uuid[])) AND EXISTS(SELECT 1 FROM display_plan_grants live_grant WHERE live_grant.household_id=plan.household_id AND live_grant.display_id=$2::uuid AND live_grant.summary_read) ORDER BY person.display_name NULLS FIRST,kind.key,plan.id`,
        [
          actor.householdId,
          actor.id,
          permittedPeople,
          today,
          grant.original_read,
        ],
      )
    ).rows;
    const base = previewTag
      ? `/api/v1/households/${actor.householdId}/displays/${actor.id}/preview/plans`
      : "/api/v1/display/plans";
    return {
      householdDate: today,
      nextHouseholdDate: tomorrow,
      items: rows.map((row) => {
        const plan = mapPlan(
          row,
          locale,
          grant.original_read
            ? `${base}/${row.id}/original${previewTag ? `?s=${previewTag}` : ""}`
            : undefined,
        );
        return {
          ...plan,
          reminders: plan.reminders.filter(
            (reminder: Reminder) =>
              reminder.date === today || reminder.date === tomorrow,
          ),
        };
      }),
      originalsAllowed: grant.original_read,
      ...(previewTag ? { selectionTag: previewTag } : {}),
    };
  }
  async originalDisplay(
    actor: PlanDisplayActor,
    id: string,
    manager?: PlanMemberActor,
  ) {
    if (actor.privacyMode || !actor.cards.includes("plans"))
      throw new DomainError("NOT_FOUND", 404);
    const permittedPeople = actor.selectedPersonIds.filter((personId) =>
        actor.profilePersonIds.includes(personId),
      ),
      timezone =
        (
          await pool.query<{ timezone: string }>(
            `SELECT timezone FROM households WHERE id=$1`,
            [actor.householdId],
          )
        ).rows[0]?.timezone ?? "UTC",
      today = localDateInTimezone(new Date(), timezone);
    return transaction(async (client) => {
      if (manager) await liveMember(client, manager, "display.manage");
      const personAccess = manager
        ? `(plan.subject_person_id IS NULL OR (plan.subject_person_id=ANY($5::uuid[]) AND EXISTS(SELECT 1 FROM display_person_grants profile WHERE profile.household_id=plan.household_id AND profile.display_id=display.id AND profile.person_id=plan.subject_person_id AND profile.profile_allowed)))`
        : `(plan.subject_person_id IS NULL OR (EXISTS(SELECT 1 FROM display_person_grants profile WHERE profile.household_id=plan.household_id AND profile.display_id=display.id AND profile.person_id=plan.subject_person_id AND profile.profile_allowed) AND ((display.person_ids_override IS NULL AND EXISTS(SELECT 1 FROM display_setup_people selected WHERE selected.household_id=plan.household_id AND selected.setup_id=display.setup_id AND selected.person_id=plan.subject_person_id)) OR plan.subject_person_id=ANY(COALESCE(display.person_ids_override,'{}'::uuid[])))))`;
      const row = (
        await client.query<{ original_pdf: Buffer; content_sha256: string }>(
          `SELECT plan.original_pdf,plan.content_sha256 FROM plans plan
            JOIN display_plan_grants grant_row ON grant_row.household_id=plan.household_id AND grant_row.display_id=$2 AND grant_row.summary_read AND grant_row.original_read
            JOIN displays display ON display.id=grant_row.display_id AND display.household_id=grant_row.household_id AND display.credential_hash=$4 AND display.revoked_at IS NULL AND display.credential_expires_at>clock_timestamp() AND display.privacy_mode=false
            JOIN display_setups setup ON setup.id=display.setup_id AND setup.household_id=display.household_id
            WHERE plan.household_id=$1 AND plan.id=$3 AND plan.current AND (plan.retention_until IS NULL OR plan.retention_until>=current_date)
              AND plan.period_start<=($6::date+1) AND plan.period_end>=$6::date AND ${personAccess} AND $5::uuid[] IS NOT NULL AND ($7::boolean OR setup.cards ? 'plans')
            FOR SHARE OF plan,grant_row,display,setup`,
          [
            actor.householdId,
            actor.id,
            id,
            actor.credentialHash,
            permittedPeople,
            today,
            Boolean(manager),
          ],
        )
      ).rows[0];
      if (!row) throw new DomainError("NOT_FOUND", 404);
      if (manager) await liveMember(client, manager, "display.manage");
      return { bytes: row.original_pdf, etag: `"plan-${row.content_sha256}"` };
    });
  }
}

export async function runPlanInboxBatch(limit = 2): Promise<{
  claimed: number;
  succeeded: number;
  failed: number;
  purged: number;
}> {
  const abandoned = await transaction(async (client) => {
    const rows = (
      await client.query<any>(`SELECT plan.id,plan.household_id,plan.subject_person_id,plan.kind_id,plan.created_at,kind.retention_months,household.timezone
      FROM plans plan JOIN plan_kinds kind ON kind.id=plan.kind_id JOIN households household ON household.id=plan.household_id
      WHERE plan.status='processing' AND plan.processing_attempts>=3 AND plan.processing_lease_expires_at<clock_timestamp()
      ORDER BY plan.processing_lease_expires_at,plan.id FOR UPDATE OF plan SKIP LOCKED LIMIT 20`)
    ).rows;
    for (const row of rows) {
      const period = isoWeek(
        localDateInTimezone(new Date(row.created_at), row.timezone),
      );
      await client.query(
        `UPDATE plans SET current=false,replaced_by_id=$6 WHERE household_id=$1 AND kind_id=$2 AND subject_person_id IS NOT DISTINCT FROM $3 AND period_start=$4 AND period_end=$5 AND current`,
        [
          row.household_id,
          row.kind_id,
          row.subject_person_id,
          period.from,
          period.to,
          row.id,
        ],
      );
      await client.query(
        `UPDATE plans SET status='failed',failure_code='timeout',period_start=$2,period_end=$3,period_week=$4,period_source='fallback',current=true,retention_until=CASE WHEN $5::int IS NULL THEN NULL ELSE ($3::date+make_interval(months=>$5))::date END,processing_token=NULL,processing_lease_expires_at=NULL,processed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE id=$1`,
        [row.id, period.from, period.to, period.week, row.retention_months],
      );
    }
    return rows.length;
  });
  const claimed = await transaction(async (client) => {
    const token = randomUUID();
    const rows = (
      await client.query<{ id: string; original_pdf: Buffer }>(
        `WITH candidates AS (
      SELECT id FROM plans WHERE (status='pending' OR (status='processing' AND processing_lease_expires_at<clock_timestamp())) AND processing_attempts<3
      ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT $1
    ) UPDATE plans plan SET status='processing',processing_token=$2,processing_lease_expires_at=clock_timestamp()+interval '30 seconds',processing_attempts=processing_attempts+1,updated_at=clock_timestamp()
      FROM candidates WHERE plan.id=candidates.id RETURNING plan.id,plan.original_pdf`,
        [limit, token],
      )
    ).rows;
    return { token, rows };
  });
  let succeeded = 0,
    failed = abandoned;
  for (const row of claimed.rows) {
    const extracted = await extractPlanPdf(row.original_pdf);
    await transaction(async (client) => {
      const locked = (
        await client.query<any>(
          `SELECT plan.id,plan.household_id,plan.subject_person_id,plan.kind_id,plan.created_at,kind.retention_months,household.timezone
        FROM plans plan JOIN plan_kinds kind ON kind.id=plan.kind_id JOIN households household ON household.id=plan.household_id
        WHERE plan.id=$1 AND plan.processing_token=$2 AND plan.status='processing' FOR UPDATE`,
          [row.id, claimed.token],
        )
      ).rows[0];
      if (!locked) return;
      const today = localDateInTimezone(
        new Date(locked.created_at),
        locked.timezone,
      );
      if (!extracted.ok) {
        const period = isoWeek(today);
        await client.query(
          `UPDATE plans SET current=false,replaced_by_id=$6 WHERE household_id=$1 AND kind_id=$2 AND subject_person_id IS NOT DISTINCT FROM $3 AND period_start=$4 AND period_end=$5 AND current`,
          [
            locked.household_id,
            locked.kind_id,
            locked.subject_person_id,
            period.from,
            period.to,
            row.id,
          ],
        );
        await client.query(
          `UPDATE plans SET status='failed',failure_code=$2,period_start=$3,period_end=$4,period_week=$5,period_source='fallback',current=true,
          retention_until=CASE WHEN $6::int IS NULL THEN NULL ELSE ($4::date+make_interval(months=>$6))::date END,processing_token=NULL,processing_lease_expires_at=NULL,
          processed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE id=$1`,
          [
            row.id,
            extracted.code,
            period.from,
            period.to,
            period.week,
            locked.retention_months,
          ],
        );
        failed++;
        return;
      }
      const period = derivePlanPeriod(extracted.text, today),
        result = interpretPlanText(extracted.text, period);
      await client.query(
        `UPDATE plans SET current=false,replaced_by_id=$6 WHERE household_id=$1 AND kind_id=$2 AND subject_person_id IS NOT DISTINCT FROM $3 AND period_start=$4 AND period_end=$5 AND current`,
        [
          locked.household_id,
          locked.kind_id,
          locked.subject_person_id,
          period.from,
          period.to,
          row.id,
        ],
      );
      await client.query(
        `UPDATE plans SET status='ready',failure_code=NULL,extracted_text=$2,summary=$3,reminders=$4,period_start=$5,period_end=$6,period_week=$7,period_source=$8,current=true,
        retention_until=CASE WHEN $9::int IS NULL THEN NULL ELSE ($6::date+make_interval(months=>$9))::date END,processing_token=NULL,processing_lease_expires_at=NULL,
        processed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1 WHERE id=$1`,
        [
          row.id,
          extracted.text,
          result.summary,
          JSON.stringify(result.reminders),
          period.from,
          period.to,
          period.week,
          period.source,
          locked.retention_months,
        ],
      );
      succeeded++;
    });
  }
  const purged =
    (
      await pool.query(
        `DELETE FROM plans WHERE id IN (SELECT id FROM plans WHERE retention_until IS NOT NULL AND retention_until<current_date ORDER BY retention_until,id LIMIT 100) RETURNING id`,
      )
    ).rowCount ?? 0;
  return { claimed: claimed.rows.length, succeeded, failed, purged };
}

export const planInboxService = new PlanInboxService();
