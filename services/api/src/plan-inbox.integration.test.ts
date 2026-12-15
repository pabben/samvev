import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { hashPassword, opaqueToken, tokenHash } from "@samvev/core";
import { roleCapabilityPresets } from "@samvev/contracts";
import { buildApp } from "./app.ts";
import { migrate } from "./db/migrate.ts";
import { pool } from "./db.ts";
import { planInboxService, runPlanInboxBatch } from "./plan-inbox/service.ts";

const origin = "https://plan-inbox.test.invalid";
let app: FastifyInstance,
  householdId: string,
  personId: string,
  otherPersonId: string,
  adminCookie: string,
  csrf: string,
  displayId: string,
  displayCookie: string,
  setupId: string;
function cookies(response: LightMyRequestResponse) {
  const raw = response.headers["set-cookie"];
  return (Array.isArray(raw) ? raw : [raw!])
    .map((value) => value.split(";")[0])
    .join("; ");
}
function adminHeaders() {
  return { cookie: adminCookie, "x-csrf-token": csrf, origin };
}
function pdf(text: string): Buffer {
  const escaped = text
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
  ];
  let output = "%PDF-1.4\n",
    offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((value) => String(value).padStart(10, "0") + " 00000 n ")
    .join(
      "\n",
    )}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output);
}
function multipart(
  token: string,
  fields: Record<string, string>,
  file: Buffer,
) {
  const boundary = "samvev-synthetic-plan-boundary",
    parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields))
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="synthetic.pdf"\r\nContent-Type: application/pdf\r\n\r\n`,
    ),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    method: "POST" as const,
    url: "/api/v1/plan-inbox",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat(parts),
  };
}
function memberMultipart(
  headers:Record<string,string>,
  fields:Record<string,string>,
  file:Buffer,
) {
  const request=multipart('unused-member-token-000000000000',fields,file);
  return{
    ...request,
    url:`/api/v1/households/${householdId}/plans`,
    headers:{...headers,'content-type':request.headers['content-type']},
  };
}

before(async () => {
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (database.hostname !== "test-db" || database.pathname !== "/samvev_test")
    throw new Error("Plan inbox refuses a non-isolated test database");
  await migrate();
  await pool.query(
    "TRUNCATE installations,pairing_requests,rate_limits RESTART IDENTITY CASCADE",
  );
  app = await buildApp({
    runtimeConfig: {
      publicOrigin: origin,
      secureCookies: true,
      trustProxy: false,
    },
  });
  const begin = await app.inject({
      method: "POST",
      url: "/api/v1/setup/begin",
      headers: { origin },
    }),
    claim = await app.inject({
      method: "POST",
      url: "/api/v1/setup/claim",
      headers: { origin },
      payload: {
        claimToken: begin.json().claimToken,
        owner: {
          displayName: "Synthetic plan owner",
          email: "plan-owner@test.invalid",
          password: "Synthetic-plan-owner-pass-42",
        },
        household: {
          name: "Synthetic plan household",
          timezone: "Europe/Oslo",
          locale: "nb",
        },
        preferences: { locale: "nb", theme: "light" },
      },
    });
  assert.equal(claim.statusCode, 200, claim.body);
  householdId = claim.json().householdId;
  adminCookie = cookies(claim);
  csrf = claim.json().csrfToken;
  personId = (
    await pool.query<{ id: string }>(
      `INSERT INTO persons(household_id,display_name,age_group) VALUES($1,'Synthetic plan member','child') RETURNING id`,
      [householdId],
    )
  ).rows[0]!.id;
  otherPersonId = (
    await pool.query<{ id: string }>(
      `INSERT INTO persons(household_id,display_name,age_group) VALUES($1,'Synthetic other member','child') RETURNING id`,
      [householdId],
    )
  ).rows[0]!.id;
  const account = (
    await pool.query<{ id: string }>(
      `INSERT INTO accounts(installation_id,email_normalized,password_hash,locale,theme) SELECT installation_id,'plan-member@test.invalid',$2,'en','dark' FROM households WHERE id=$1 RETURNING id`,
      [householdId, await hashPassword("Synthetic-plan-member-pass-42")],
    )
  ).rows[0]!;
  await pool.query(
    `INSERT INTO memberships(household_id,account_id,person_id,role_preset,capabilities) VALUES($1,$2,$3,'member',$4)`,
    [
      householdId,
      account.id,
      personId,
      JSON.stringify(roleCapabilityPresets.member),
    ],
  );
  setupId = (
    await pool.query<{ id: string }>(
      `INSERT INTO display_setups(household_id,name,locale,theme,is_default,cards,card_order) VALUES($1,'Synthetic plan setup','nb','light',true,'["plans"]','["plans"]') RETURNING id`,
      [householdId],
    )
  ).rows[0]!.id;
  await pool.query(
    `UPDATE display_setups SET cards='["plans"]',card_order='["plans"]' WHERE id=$1`,
    [setupId],
  );
  await pool.query(`DELETE FROM display_setup_people WHERE setup_id=$1`, [
    setupId,
  ]);
  await pool.query(
    `INSERT INTO display_setup_people(household_id,setup_id,person_id) VALUES($1,$2,$3),($1,$2,$4)`,
    [householdId, setupId, personId, otherPersonId],
  );
  const displayToken = opaqueToken();
  displayId = (
    await pool.query<{ id: string }>(
      `INSERT INTO displays(household_id,setup_id,name,credential_hash,credential_expires_at) VALUES($1,$2,'Synthetic plan display',$3,clock_timestamp()+interval '30 days') RETURNING id`,
      [householdId, setupId, tokenHash(displayToken)],
    )
  ).rows[0]!.id;
  displayCookie = `samvev_display=${displayToken}`;
  await pool.query(
    `INSERT INTO display_person_grants(household_id,display_id,person_id,profile_allowed) VALUES($1,$2,$3,true)`,
    [householdId, displayId, personId],
  );
});
after(async () => {
  await app.close();
  await pool.end();
});

test("upload is strict, idempotent, revocable and final transaction reauthenticates", async () => {
  const createdKey = await app.inject({
    method: "POST",
    url: `/api/v1/households/${householdId}/plan-inbox/upload-credentials`,
    headers: adminHeaders(),
    payload: { name: "Synthetic iPhone" },
  });
  assert.equal(createdKey.statusCode, 201, createdKey.body);
  const token = createdKey.json().token as string,
    credential = createdKey.json().credential;
  const invalid = await app.inject(
    multipart(
      token,
      { subject: personId, kind: "weekly" },
      Buffer.from("not a pdf"),
    ),
  );
  assert.equal(invalid.statusCode, 422, invalid.body);
  const document = pdf("Tirsdag 08:15 Sted: Syntetisk hall");
  const first = await app.inject(
    multipart(
      token,
      { subject: personId, kind: "weekly", title: "Synthetic current plan" },
      document,
    ),
  );
  assert.equal(first.statusCode, 201, first.body);
  const duplicate = await app.inject(
    multipart(token, { subject: personId, kind: "weekly" }, document),
  );
  assert.equal(duplicate.statusCode, 200, duplicate.body);
  assert.equal(duplicate.json().duplicate, true);
  const conflict = await app.inject(
    multipart(token, { subject: otherPersonId, kind: "weekly" }, document),
  );
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.deepEqual(conflict.json().error.details, {
    reason: "plan_file_already_used",
  });
  const malformed = await app.inject(
    multipart(
      token,
      { subject: personId, kind: "training", title: "Synthetic malformed PDF" },
      Buffer.from("%PDF-not-a-valid-document"),
    ),
  );
  assert.equal(malformed.statusCode, 201, malformed.body);
  const quotaCandidate = pdf("Synthetic quota candidate"),
    usage = (
      await pool.query<{ stored_bytes: string }>(
        `SELECT stored_bytes::text FROM plan_household_usage WHERE household_id=$1`,
        [householdId],
      )
    ).rows[0]!;
  await pool.query(
    `UPDATE plan_household_usage SET max_bytes=$2 WHERE household_id=$1`,
    [householdId, Number(usage.stored_bytes) + quotaCandidate.length - 1],
  );
  const quota = await app.inject(
    multipart(token, { subject: personId, kind: "kamp" }, quotaCandidate),
  );
  assert.equal(quota.statusCode, 413, quota.body);
  assert.equal(
    quota.json().error.details.reason,
    "plan_household_quota_exceeded",
  );
  await pool.query(
    `UPDATE plan_household_usage SET max_bytes=1073741824 WHERE household_id=$1`,
    [householdId],
  );
  const preauthenticated = await planInboxService.authenticate(
    `Bearer ${token}`,
  );
  await pool.query(
    `UPDATE plan_upload_credentials SET revoked_at=clock_timestamp(),revision=revision+1 WHERE id=$1`,
    [credential.id],
  );
  await assert.rejects(
    () =>
      planInboxService.upload(preauthenticated, {
        pdf: pdf("Synthetic revoked request"),
        subject: personId,
        kind: "weekly",
        locale: "en",
      }),
    /UNAUTHENTICATED/,
  );
  assert.equal(
    (
      await app.inject(
        multipart(
          token,
          { subject: personId, kind: "weekly" },
          pdf("Synthetic after revoke"),
        ),
      )
    ).statusCode,
    401,
  );
  const processed = await runPlanInboxBatch();
  assert.equal(processed.succeeded, 1);
  assert.equal(processed.failed, 1);
  const plan = (
    await pool.query<{
      id: string;
      status: string;
      current: boolean;
      period_source: string;
    }>(`SELECT id,status,current,period_source FROM plans WHERE id=$1`, [
      first.json().planId,
    ])
  ).rows[0]!;
  assert.deepEqual(
    { status: plan.status, current: plan.current, source: plan.period_source },
    { status: "ready", current: true, source: "fallback" },
  );
  assert.deepEqual(
    (
      await pool.query(
        `SELECT status,current,period_source,original_bytes FROM plans WHERE id=$1`,
        [malformed.json().planId],
      )
    ).rows[0],
    {
      status: "failed",
      current: true,
      period_source: "fallback",
      original_bytes: 25,
    },
  );
});

test("member, display, preview and original PDF scopes are server enforced", async () => {
  const memberLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin },
      payload: {
        email: "plan-member@test.invalid",
        password: "Synthetic-plan-member-pass-42",
      },
    }),
    memberCookie = cookies(memberLogin);
  const own = await app.inject({
    method: "GET",
    url: `/api/v1/households/${householdId}/plans`,
    headers: { cookie: memberCookie },
  });
  assert.equal(own.statusCode, 200, own.body);
  assert.equal(own.json().plans.length, 2);
  assert.equal(own.json().kinds.length, 4);
  const ownOriginal = await app.inject({
    method: "GET",
    url: own.json().plans[0].originalUrl,
    headers: { cookie: memberCookie },
  });
  assert.equal(ownOriginal.statusCode, 200, ownOriginal.body);
  assert.equal(
    ownOriginal.headers["content-security-policy"],
    "default-src 'none'; sandbox",
  );
  const otherKind = (
    await pool.query<{ id: string }>(
      `SELECT id FROM plan_kinds WHERE household_id=$1 AND key='other'`,
      [householdId],
    )
  ).rows[0]!.id;
  const hiddenPlan = (
    await pool.query<{ id: string }>(
      `INSERT INTO plans(household_id,subject_person_id,kind_id,title,content_sha256,original_pdf,status,period_start,period_end,period_week,period_source,current) VALUES($1,$2,$3,'Synthetic hidden plan',$4,$5,'ready',current_date-1,current_date+1,50,'document',true) RETURNING id`,
      [
        householdId,
        otherPersonId,
        otherKind,
        "a".repeat(64),
        pdf("Synthetic hidden"),
      ],
    )
  ).rows[0]!;
  const limited = await app.inject({
    method: "GET",
    url: `/api/v1/households/${householdId}/plans`,
    headers: { cookie: memberCookie },
  });
  assert.equal(
    limited.json().plans.length,
    2,
    "a member must not receive another child profile plan",
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `/api/v1/households/${householdId}/plans/${hiddenPlan.id}/original`,
        headers: { cookie: memberCookie },
      })
    ).statusCode,
    404,
  );
  const grant = await app.inject({
    method: "PATCH",
    url: `/api/v1/households/${householdId}/displays/${displayId}/plan-grant`,
    headers: adminHeaders(),
    payload: { expectedRevision: 1, summaryRead: true, originalRead: true },
  });
  assert.equal(grant.statusCode, 200, grant.body);
  assert.deepEqual(grant.json(), {
    summaryRead: true,
    originalRead: true,
    revision: 2,
  });
  const projection = await app.inject({
    method: "GET",
    url: "/api/v1/display/projection",
    headers: { cookie: displayCookie },
  });
  assert.equal(projection.statusCode, 200, projection.body);
  assert.equal(projection.json().plans.items.length, 2);
  assert.ok(
    projection
      .json()
      .plans.items.every(
        (item: { subject: { personId: string } }) =>
          item.subject.personId === personId,
      ),
  );
  const projectedPlan = projection
    .json()
    .plans.items.find((item: { status: string }) => item.status === "ready");
  const failedPlan = projection
    .json()
    .plans.items.find((item: { status: string }) => item.status === "failed");
  assert.ok(projectedPlan?.originalUrl);
  assert.ok(failedPlan?.originalUrl);
  const original = await app.inject({
    method: "GET",
    url: projectedPlan.originalUrl,
    headers: { cookie: displayCookie },
  });
  assert.equal(original.statusCode, 200, original.body);
  assert.equal(original.headers["content-type"], "application/pdf");
  assert.equal(original.headers["x-content-type-options"], "nosniff");
  assert.equal(
    original.headers["content-security-policy"],
    "default-src 'none'; sandbox",
  );
  const selection = {
      cards: ["plans"],
      familyLayoutEnabled: true,
      allSources: false,
      allSensors: false,
      personIds: [personId],
      sourceIds: [],
      calendarSourceIds: [],
      sensorIds: [],
      albumIds: [],
      backgroundId: null,
    },
    tag = Buffer.from(JSON.stringify(selection)).toString("base64url"),
    previewUrl = `/api/v1/households/${householdId}/displays/${displayId}/preview/plans/${projectedPlan.id}/original?s=${tag}`;
  const previewOriginal = await app.inject({
    method: "GET",
    url: previewUrl,
    headers: { cookie: adminCookie },
  });
  assert.equal(previewOriginal.statusCode, 200, previewOriginal.body);
  assert.equal(
    previewOriginal.headers["content-security-policy"],
    "default-src 'none'; sandbox",
  );
  const revokeOriginal = await app.inject({
    method: "PATCH",
    url: `/api/v1/households/${householdId}/displays/${displayId}/plan-grant`,
    headers: adminHeaders(),
    payload: { expectedRevision: 2, summaryRead: false, originalRead: false },
  });
  assert.equal(revokeOriginal.statusCode, 200, revokeOriginal.body);
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: projectedPlan.originalUrl,
        headers: { cookie: displayCookie },
      })
    ).statusCode,
    404,
  );
  const restoreOriginal = await app.inject({
    method: "PATCH",
    url: `/api/v1/households/${householdId}/displays/${displayId}/plan-grant`,
    headers: adminHeaders(),
    payload: { expectedRevision: 3, summaryRead: true, originalRead: true },
  });
  assert.equal(restoreOriginal.statusCode, 200, restoreOriginal.body);
  await pool.query(`UPDATE displays SET privacy_mode=true WHERE id=$1`, [
    displayId,
  ]);
  const privateProjection = await app.inject({
    method: "GET",
    url: "/api/v1/display/projection",
    headers: { cookie: displayCookie },
  });
  assert.deepEqual(privateProjection.json().plans.items, []);
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: projectedPlan.originalUrl,
        headers: { cookie: displayCookie },
      })
    ).statusCode,
    404,
  );
  await pool.query(`UPDATE displays SET privacy_mode=false WHERE id=$1`, [
    displayId,
  ]);
});

test("replacement archives the prior plan and retention purge removes bytes and data", async () => {
  const token = opaqueToken(),
    hash = tokenHash(token),
    accountId = (
      await pool.query<{ account_id: string }>(
        `SELECT account_id FROM memberships WHERE household_id=$1 AND role_preset='installation_admin'`,
        [householdId],
      )
    ).rows[0]!.account_id;
  await pool.query(
    `INSERT INTO plan_upload_credentials(household_id,name,token_hash,created_by_account_id) VALUES($1,'Synthetic replacement',$2,$3)`,
    [householdId, hash, accountId],
  );
  const replacement = await app.inject(
    multipart(
      token,
      { subject: personId, kind: "weekly" },
      pdf("Onsdag ta med syntetisk bok"),
    ),
  );
  assert.equal(replacement.statusCode, 201, replacement.body);
  assert.equal((await runPlanInboxBatch()).succeeded, 1);
  const versions = (
    await pool.query<{ id: string; current: boolean }>(
      `SELECT id,current FROM plans WHERE household_id=$1 AND subject_person_id=$2 AND kind_id=(SELECT id FROM plan_kinds WHERE household_id=$1 AND key='weekly') ORDER BY created_at`,
      [householdId, personId],
    )
  ).rows;
  assert.equal(versions.length, 2);
  assert.deepEqual(
    versions.map((row) => row.current),
    [false, true],
  );
  const removedCurrent = await app.inject({
    method: "DELETE",
    url: `/api/v1/households/${householdId}/plans/${versions[1]!.id}`,
    headers: adminHeaders(),
    payload: { expectedRevision: 2 },
  });
  assert.equal(removedCurrent.statusCode, 200, removedCurrent.body);
  assert.equal(removedCurrent.json().restoredPlanId, versions[0]!.id);
  assert.equal(
    (
      await pool.query<{ current: boolean; replaced_by_id: string | null }>(
        `SELECT current,replaced_by_id FROM plans WHERE id=$1`,
        [versions[0]!.id],
      )
    ).rows[0]!.current,
    true,
  );
  await pool.query(
    `UPDATE plans SET retention_until=current_date-1 WHERE id=$1`,
    [versions[0]!.id],
  );
  const purged = await runPlanInboxBatch(0);
  assert.equal(purged.purged, 1);
  assert.equal(
    (await pool.query(`SELECT 1 FROM plans WHERE id=$1`, [versions[0]!.id]))
      .rowCount,
    0,
  );
});

test("member upload requires management, preserves Bearer upload and confines selectors to the household",async()=>{
  const memberLogin=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{email:'plan-member@test.invalid',password:'Synthetic-plan-member-pass-42'}});
  assert.equal(memberLogin.statusCode,200,memberLogin.body);
  const memberHeaders={cookie:cookies(memberLogin),'x-csrf-token':memberLogin.json().csrfToken,origin};
  const forbidden=await app.inject(memberMultipart(memberHeaders,{subject:personId,kind:'weekly'},pdf('Synthetic member forbidden upload')));
  assert.equal(forbidden.statusCode,403,forbidden.body);

  const noCsrf=await app.inject(memberMultipart({cookie:adminCookie,origin},{subject:personId,kind:'weekly'},pdf('Synthetic missing csrf upload')));
  assert.equal(noCsrf.statusCode,403,noCsrf.body);
  assert.equal(noCsrf.json().error.code,'CSRF_REQUIRED');

  const wrongOrigin=await app.inject(memberMultipart({...adminHeaders(),origin:'https://untrusted.test.invalid'},{subject:personId,kind:'weekly'},pdf('Synthetic rejected origin upload')));
  assert.equal(wrongOrigin.statusCode,403,wrongOrigin.body);
  assert.equal(wrongOrigin.json().error.code,'CSRF_REQUIRED');

  const installationId=(await pool.query<{installation_id:string}>('SELECT installation_id FROM households WHERE id=$1',[householdId])).rows[0]!.installation_id;
  const otherHousehold=(await pool.query<{id:string}>(`INSERT INTO households(installation_id,name,timezone,default_locale) VALUES($1,'Synthetic isolated plan household','Europe/Oslo','en') RETURNING id`,[installationId])).rows[0]!.id;
  const otherPerson=(await pool.query<{id:string}>(`INSERT INTO persons(household_id,display_name,age_group) VALUES($1,'Synthetic isolated member','adult') RETURNING id`,[otherHousehold])).rows[0]!.id;
  const otherKind=(await pool.query<{id:string}>(`SELECT id FROM plan_kinds WHERE household_id=$1 AND key='weekly'`,[otherHousehold])).rows[0]!.id;
  const foreignTarget=memberMultipart(adminHeaders(),{subject:'household',kind:'other'},pdf('Synthetic isolated route target'));
  foreignTarget.url=`/api/v1/households/${otherHousehold}/plans`;
  const isolatedTarget=await app.inject(foreignTarget);
  assert.equal(isolatedTarget.statusCode,404,isolatedTarget.body);
  for(const fields of [{subject:otherPerson,kind:'weekly'},{subject:personId,kind:otherKind}]){
    const isolated=await app.inject(memberMultipart(adminHeaders(),fields,pdf(`Synthetic isolated selector ${fields.subject}`)));
    assert.equal(isolated.statusCode,404,isolated.body);
  }

  const invalid=await app.inject(memberMultipart(adminHeaders(),{subject:personId,kind:'other'},Buffer.from('not a pdf')));
  assert.equal(invalid.statusCode,422,invalid.body);
  assert.equal(invalid.json().error.details.reason,'plan_pdf_invalid');
  const oversized=Buffer.alloc(20*1024*1024+1,0x20);oversized.write('%PDF-',0,'ascii');
  const tooLarge=await app.inject(memberMultipart(adminHeaders(),{subject:personId,kind:'other'},oversized));
  assert.equal(tooLarge.statusCode,413,tooLarge.body);
  assert.equal(tooLarge.json().error.details.reason,'plan_file_too_large');

  const document=pdf('Fredag 19.12.2026 syntetisk nettplan');
  const created=await app.inject(memberMultipart(adminHeaders(),{subject:'household',kind:'other',title:'Synthetic web plan'},document));
  assert.equal(created.statusCode,201,created.body);
  assert.equal(created.json().duplicate,false);
  const duplicate=await app.inject(memberMultipart(adminHeaders(),{subject:'household',kind:'other'},document));
  assert.equal(duplicate.statusCode,200,duplicate.body);
  assert.equal(duplicate.json().duplicate,true);
  const audit=(await pool.query<{actor_type:string;actor_id:string;subject_id:string}>(`SELECT actor_type,actor_id,subject_id FROM audit_events WHERE action='plan.uploaded' AND subject_id=$1`,[created.json().planId])).rows[0];
  const owner=(await pool.query<{account_id:string}>(`SELECT account_id FROM memberships WHERE household_id=$1 AND role_preset='installation_admin'`,[householdId])).rows[0]!.account_id;
  assert.deepEqual(audit,{actor_type:'account',actor_id:owner,subject_id:created.json().planId});

  const bearerKey=opaqueToken();
  await pool.query(`INSERT INTO plan_upload_credentials(household_id,name,token_hash,created_by_account_id) VALUES($1,'Synthetic bearer parity',$2,$3)`,[householdId,tokenHash(bearerKey),owner]);
  const bearer=await app.inject(multipart(bearerKey,{subject:personId,kind:'other'},pdf('Synthetic Bearer route remains active')));
  assert.equal(bearer.statusCode,201,bearer.body);
});
