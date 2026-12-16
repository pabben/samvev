import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import type {FastifyInstance} from 'fastify';
import {opaqueToken,tokenHash} from '@samvev/core';
import {buildApp} from './app.ts';
import {pool} from './db.ts';
import {migrate} from './db/migrate.ts';
import {assistantAccessService} from './assistant-access/service.ts';

const origin='https://assistant.test.invalid';
const base='/api/v1/assistant';
const key='sv_assistant_'+opaqueToken();
const bearer={authorization:'Bearer '+key};
const fullScopes=[
  'mcp:people:read','mcp:displays:read','mcp:displays:setup:read',
  'mcp:displays:layout:write','mcp:displays:appearance:write',
  'assistant:display-grants:write','assistant:plan-kinds:read','assistant:plan-kinds:write',
  'assistant:plans:upload','assistant:operations:read',
];
let app: FastifyInstance;
let householdId: string;
let installationId: string;
let accountId: string;
let foreignHousehold: string;
let foreignDisplay: string;
let keyId: string;
let admin: {cookie:string;origin:string;'x-csrf-token':string};

before(async()=>{
  await migrate();
  await pool.query('TRUNCATE installations,rate_limits RESTART IDENTITY CASCADE');
  app=await buildApp({runtimeConfig:{publicOrigin:origin,secureCookies:true,trustProxy:false}});
  const begin=await app.inject({method:'POST',url:'/api/v1/setup/begin',headers:{origin}});
  assert.equal(begin.statusCode,200);
  const claim=await app.inject({method:'POST',url:'/api/v1/setup/claim',headers:{origin},payload:{
    claimToken:begin.json().claimToken,
    owner:{displayName:'Synthetic Assistant Test Owner',email:'assistant-owner@test.invalid',password:'Synthetic-assistant-owner-2026'},
    household:{name:'Synthetic Assistant Test Household',timezone:'Europe/Oslo',locale:'en'},
    preferences:{locale:'en',theme:'light'},
  }});
  assert.equal(claim.statusCode,200);
  householdId=claim.json().householdId;
  const raw=claim.headers['set-cookie'];
  admin={cookie:(Array.isArray(raw)?raw:[raw!]).map(value=>value.split(';')[0]).join('; '),origin,'x-csrf-token':claim.json().csrfToken};
  ({account_id:accountId,installation_id:installationId}=(await pool.query<{account_id:string;installation_id:string}>(`
    SELECT account_id,installation_id FROM memberships JOIN households ON households.id=memberships.household_id WHERE household_id=$1`,[householdId])).rows[0]!);
  foreignHousehold=(await pool.query<{id:string}>(`INSERT INTO households(installation_id,name,timezone,default_locale)
    VALUES($1,'Synthetic Foreign Household','Europe/Oslo','en') RETURNING id`,[installationId])).rows[0]!.id;
  foreignDisplay=(await pool.query<{id:string}>(`INSERT INTO displays(household_id,name,locale,theme)
    VALUES($1,'Synthetic Foreign Display','en','light') RETURNING id`,[foreignHousehold])).rows[0]!.id;
  keyId=(await pool.query<{id:string}>(`INSERT INTO assistant_access_keys(installation_id,household_id,name,token_hash,expires_at,created_by_account_id,scopes)
    VALUES($1,$2,'Synthetic Assistant',$3,clock_timestamp()+interval '6 months',$4,$5) RETURNING id`,
    [installationId,householdId,tokenHash(key),accountId,fullScopes])).rows[0]!.id;
});

after(async()=>{await app?.close();await pool.end();});

test('assistant accepts only its explicit API operations and safe people projection',async()=>{
  assert.equal((await app.inject({url:base+'/people'})).statusCode,401);
  const people=await app.inject({url:base+'/people',headers:bearer});
  assert.equal(people.statusCode,200);
  assert.deepEqual(Object.keys(people.json().people[0]).sort(),['displayName','id']);
  const household=`/api/v1/households/${householdId}`;
  const forbidden=[
    ['GET','/api/v1/me'],['GET',`${household}/messages`],
    ['GET',`${household}/activities`],['GET',`${household}/media/albums`],
    ['GET',`${household}/groceries`],['GET',`${household}/plans`],
    ['GET',`${household}/plans/${keyId}/original`],['GET','/api/v1/display/projection'],
    ['POST',`${household}/displays/${foreignDisplay}/preview`],
    ['PATCH',`${household}/people/${keyId}`],['POST',`${household}/people`],
    ['POST',`${household}/invitations`],['POST','/api/v1/auth/change-password'],
    ['PATCH',`${household}/memberships/${keyId}`],
    ['GET',`${household}/assistant-keys`],['POST',`${household}/assistant-keys/${keyId}/revoke`],
    ['POST',`${household}/plan-inbox/upload-credentials`],
    ['GET',`/api/v1/installations/${installationId}/calendar-providers`],
    ['DELETE',household],['DELETE',`${household}/people/${keyId}`],
    ['DELETE',`${household}/plans/${keyId}`],
    ['GET',base+'/plans'],['GET',base+'/messages'],['POST',base+'/keys'],
  ] as const;
  for(const [method,url] of forbidden){
    const result=await app.inject({method,url,headers:{...admin,...bearer}});
    assert.ok([401,403,404,405].includes(result.statusCode),`${method} ${url} returned ${result.statusCode}`);
    assert.ok(!result.body.includes(key));
  }
  const foreign=await app.inject({method:'PATCH',url:`${base}/displays/${foreignDisplay}`,headers:bearer,payload:{privacyMode:true}});
  assert.ok([403,404].includes(foreign.statusCode));
  assert.equal((await pool.query('SELECT privacy_mode FROM displays WHERE id=$1',[foreignDisplay])).rows[0].privacy_mode,false);
  const displays=await app.inject({url:base+'/displays',headers:bearer});
  assert.equal(displays.statusCode,200);
  assert.ok(!displays.body.includes(foreignDisplay));
});

test('assistant writes are explicitly scoped, sanitized and attributed',async()=>{
  const display=(await pool.query<{id:string}>(`INSERT INTO displays(household_id,name,locale,theme,credential_hash)
    VALUES($1,'Synthetic Local Display','en','light','synthetic-private-display-credential') RETURNING id`,[householdId])).rows[0]!.id;
  const disallowed=await app.inject({method:'PATCH',url:`${base}/displays/${display}`,headers:bearer,payload:{revoked:true}});
  assert.ok([400,403,422].includes(disallowed.statusCode));
  const displayWrite=await app.inject({method:'PATCH',url:`${base}/displays/${display}`,headers:bearer,payload:{theme:'dark'}});
  assert.equal(displayWrite.statusCode,200,displayWrite.body);
  assert.doesNotMatch(displayWrite.body,/synthetic-private-display-credential|credentialHash|credential_hash/);
  assert.equal((await pool.query('SELECT theme FROM displays WHERE id=$1',[display])).rows[0].theme,'dark');

  const person=(await pool.query<{id:string}>('SELECT id FROM persons WHERE household_id=$1 LIMIT 1',[householdId])).rows[0]!.id;
  const setupInput={
    name:'Synthetic assistant setup',cards:['plans','family_layout'],cardOrder:['family_layout','plans'],
    familyLayoutEnabled:true,allSources:false,allSensors:false,personIds:[person],sourceIds:[],
    calendarSourceIds:[],sensorIds:[],locale:'en',theme:'light',
  };
  const setup=await app.inject({method:'POST',url:base+'/display-setups',headers:bearer,payload:setupInput});
  assert.equal(setup.statusCode,201,setup.body);
  const setupItem=setup.json().setup??setup.json();
  const edit=await app.inject({method:'PATCH',url:`${base}/display-setups/${setupItem.id}`,headers:bearer,
    payload:{...setupInput,expectedRevision:setupItem.revision,personIds:[],cards:['plans'],cardOrder:['plans']}});
  assert.equal(edit.statusCode,200,edit.body);
  const selected=await pool.query('SELECT person_id FROM display_setup_people WHERE setup_id=$1',[setupItem.id]);
  assert.equal(selected.rowCount,0);

  const connection=(await pool.query<{id:string}>(`INSERT INTO integration_connections(household_id,name)
    VALUES($1,'Synthetic private connection name') RETURNING id`,[householdId])).rows[0]!.id;
  await pool.query(`INSERT INTO calendar_connections(household_id,integration_connection_id,owner_account_id,provider,name,state,credential_ciphertext,last_error_code)
    VALUES($1,$2,$3,'ics','Synthetic private calendar name','error','synthetic-private-credential','synthetic private provider response')`,
    [householdId,connection,accountId]);
  const status=await app.inject({url:base+'/operations/connections',headers:bearer});
  assert.equal(status.statusCode,200);
  assert.doesNotMatch(status.body,/Synthetic private|synthetic-private|synthetic private|credential|ciphertext/i);
  assert.match(status.body,/ics/);
  await pool.query(`UPDATE calendar_connections SET provider='home_assistant',last_error_code='CALENDAR_HA_REGISTRY_TOO_LARGE',last_sync_error_at=clock_timestamp(),last_sync_error_details=$2 WHERE integration_connection_id=$1`,[connection,JSON.stringify({reason:'calendar_ha_registry_too_large',observedBytes:17*1024*1024,maxBytes:16*1024*1024})]);
  const boundedRegistryStatus=await app.inject({url:base+'/operations/connections',headers:bearer});assert.equal(boundedRegistryStatus.statusCode,200,boundedRegistryStatus.body);const safeRegistryError=boundedRegistryStatus.json().connections.find((item:{provider:string})=>item.provider==='home_assistant')?.error;assert.equal(safeRegistryError.code,'CALENDAR_HA_REGISTRY_TOO_LARGE');assert.deepEqual(safeRegistryError.details,{observedBytes:17*1024*1024,maxBytes:16*1024*1024});assert.ok(safeRegistryError.at);assert.equal(boundedRegistryStatus.body.includes('calendar_ha_registry_too_large'),false,'the operations endpoint exposes only the allowlisted error code and numeric diagnostics');

  const boundary='synthetic-assistant-multipart';
  const upload=await app.inject({
    method:'POST',url:base+'/plans',headers:{...bearer,'content-type':`multipart/form-data; boundary=${boundary}`},
    payload:Buffer.from([
      `--${boundary}\r\nContent-Disposition: form-data; name="subject"\r\n\r\nhousehold\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nweekly\r\n`,
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="synthetic-private-name.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 synthetic-private-plan-body\r\n`,
      `--${boundary}--\r\n`,
    ].join('')),
  });
  assert.equal(upload.statusCode,201,upload.body);
  assert.doesNotMatch(upload.body,/synthetic-private|summary|original|credential/i);
  assert.deepEqual(Object.keys(upload.json()).sort(),['duplicate','kindId','kindKey','ok','planId','receivedAt','subjectPersonId']);
  assert.equal(upload.json().subjectPersonId,null);
  const plan=await pool.query<{id:string;kind_id:string}>(`SELECT id,kind_id FROM plans WHERE household_id=$1`,[householdId]);
  const saved=plan.rows[0]!;
  await pool.query(`UPDATE plans SET retention_until='2040-12-16'::date WHERE id=$1`,[saved.id]);
  const kinds=await app.inject({url:base+'/plan-kinds',headers:bearer});
  assert.equal(kinds.statusCode,200);
  const kind=kinds.json().kinds.find((entry:{id:string})=>entry.id===saved.kind_id);
  const retention=await app.inject({method:'PATCH',url:`${base}/plan-kinds/${kind.id}`,headers:bearer,
    payload:{nameNb:kind.nameNb,nameEn:kind.nameEn,expectedRevision:kind.revision,retentionMonths:1}});
  assert.equal(retention.statusCode,200,retention.body);
  assert.equal((await pool.query('SELECT retention_until::text AS until FROM plans WHERE id=$1',[saved.id])).rows[0].until,'2040-12-16');

  const writes=await pool.query<{actor_type:string;actor_id:string;subject_type:string}>(
    "SELECT actor_type,actor_id,subject_type FROM audit_events WHERE actor_id=$1 ORDER BY id",[keyId]);
  assert.ok(writes.rows.some(row=>row.actor_type==='assistant'&&row.subject_type==='display'));
  assert.ok(writes.rows.some(row=>row.actor_type==='assistant'&&row.subject_type==='plan'));
});

test('scope and request budgets are enforced independently of household membership',async()=>{
  await pool.query("UPDATE assistant_access_keys SET scopes=ARRAY['mcp:people:read'] WHERE id=$1",[keyId]);
  assert.equal((await app.inject({url:base+'/people',headers:bearer})).statusCode,200);
  assert.equal((await app.inject({url:base+'/displays',headers:bearer})).statusCode,403);
  assert.equal((await app.inject({url:base+'/plan-kinds',headers:bearer})).statusCode,403);
  const target=(await pool.query<{id:string}>('SELECT id FROM displays WHERE household_id=$1 LIMIT 1',[householdId])).rows[0]!.id;
  await pool.query("UPDATE assistant_access_keys SET scopes=ARRAY['mcp:displays:appearance:write','mcp:displays:layout:write'] WHERE id=$1",[keyId]);
  for(const payload of [{theme:'light'},{privacyMode:true}]){
    const write=await app.inject({method:'PATCH',url:`${base}/displays/${target}`,headers:bearer,payload});
    assert.equal(write.statusCode,403);
  }
  const setup=(await pool.query<{id:string;revision:number}>('SELECT id,revision FROM display_setups WHERE household_id=$1 LIMIT 1',[householdId])).rows[0]!;
  const setupWrite=await app.inject({method:'PATCH',url:`${base}/display-setups/${setup.id}`,headers:bearer,payload:{
    expectedRevision:setup.revision,name:'Synthetic write-only attempt',cards:['plans'],cardOrder:['plans'],familyLayoutEnabled:false,
    allSources:false,allSensors:false,personIds:[],sourceIds:[],calendarSourceIds:[],sensorIds:[],locale:'en',theme:'light',
  }});
  assert.equal(setupWrite.statusCode,403);
  await pool.query('UPDATE assistant_access_keys SET scopes=$2 WHERE id=$1',[keyId,fullScopes]);
  await pool.query(`UPDATE rate_limits SET attempts=10000,window_started_at=clock_timestamp()
    WHERE bucket='assistant_access_key' AND key_hash=$1`,[tokenHash(keyId)]);
  assert.equal((await app.inject({url:base+'/people',headers:bearer})).statusCode,429);
  await pool.query("DELETE FROM rate_limits WHERE bucket='assistant_access_key' AND key_hash=$1",[tokenHash(keyId)]);
});

test('operator issuance requires an unambiguous household and prevents concurrent duplicate names',async()=>{
  const option={name:'Synthetic Operator Assistant',expiresAt:new Date(Date.now()+25*86_400_000)};
  await assert.rejects(
    assistantAccessService.issueForOperator({...option,tokenHash:tokenHash(opaqueToken())}),
    (error:unknown)=>Boolean(error && typeof error==='object' && 'details' in error
      && (error.details as {reason?:string})?.reason==='assistant_household_ambiguous'),
  );
  const created=await Promise.allSettled(Array.from({length:2},()=>
    assistantAccessService.issueForOperator({...option,householdId,tokenHash:tokenHash(opaqueToken())})));
  assert.equal(created.filter(result=>result.status==='fulfilled').length,1);
  const rows=await pool.query(`SELECT creation_source,created_by_account_id FROM assistant_access_keys
    WHERE household_id=$1 AND name=$2`,[householdId,option.name]);
  assert.deepEqual(rows.rows,[{creation_source:'cli',created_by_account_id:null}]);
});

test('session login retains its own authority and an administrator can revoke a scoped key',async()=>{
  const login=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin},payload:{
    email:'assistant-owner@test.invalid',password:'Synthetic-assistant-owner-2026',
  }});
  assert.equal(login.statusCode,200);
  const path=`/api/v1/households/${householdId}/assistant-keys`;
  const list=await app.inject({url:path,headers:admin});
  assert.equal(list.statusCode,200);
  assert.equal(list.json().keys.find((row:{id:string})=>row.id===keyId).name,'Synthetic Assistant');
  assert.ok(list.json().keys.find((row:{id:string})=>row.id===keyId).lastUsedAt);
  assert.ok(!list.body.includes(key)&&!list.body.includes(tokenHash(key)));
  await pool.query(`UPDATE assistant_access_keys SET created_at=clock_timestamp()-interval '2 years', expires_at=clock_timestamp()-interval '1 year' WHERE id=$1`,[keyId]);
  assert.equal((await app.inject({url:base+'/people',headers:bearer})).statusCode,401);
  await pool.query(`UPDATE assistant_access_keys SET created_at=clock_timestamp()-interval '1 day', expires_at=clock_timestamp()+interval '6 months' WHERE id=$1`,[keyId]);
  const revoke=await app.inject({method:'POST',url:`${path}/${keyId}/revoke`,headers:admin});
  assert.ok([200,204].includes(revoke.statusCode));
  assert.equal((await app.inject({url:base+'/people',headers:bearer})).statusCode,401);
});
