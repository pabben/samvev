import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{after,before} from 'node:test';
import type {FastifyInstance,LightMyRequestResponse} from 'fastify';
import {DomainError} from '@samvev/core';
import {buildApp} from './app.ts';
import {AiCredentialVault} from './ai/credential-vault.ts';
import {CalendarService,runCalendarSyncBatch,type CalendarPage,type CalendarProvider,type CalendarTokenSet,type CalendarTransport} from './calendar/service.ts';
import {pool} from './db.ts';
import {migrate} from './db/migrate.ts';

const guard=new URL(process.env.DATABASE_URL??'');
if(guard.hostname!=='test-db'||guard.pathname!=='/samvev_test')throw new Error('Calendar sync error detail tests refuse non-isolated DATABASE_URL');

class SyntheticIcsTransport implements CalendarTransport{
  text='';
  failure:unknown;
  exchangeCode():Promise<CalendarTokenSet>{throw new Error('unused');}
  refresh():Promise<CalendarTokenSet>{throw new Error('unused');}
  revoke():Promise<'local_only'>{return Promise.resolve('local_only');}
  listCalendars():Promise<CalendarPage<never>>{throw new Error('unused');}
  listEvents():Promise<CalendarPage<never>>{throw new Error('unused');}
  fetchIcs():Promise<string>{return this.failure?Promise.reject(this.failure):Promise.resolve(this.text);}
}

let app:FastifyInstance,keyDirectory:string,ownerCookie:string,ownerCsrf:string,householdId:string;
let managerCookie:string,memberCookie:string,service:CalendarService,transport:SyntheticIcsTransport;
const cookie=(response:LightMyRequestResponse)=>{const value=response.headers['set-cookie'];return (Array.isArray(value)?value:[value!]).map((part)=>part.split(';')[0]).join('; ');};
const headers=(session:string,csrf:string)=>({cookie:session,'x-csrf-token':csrf,origin:'https://samvev.test.invalid'});
async function login(email:string,password:string){const response=await app.inject({method:'POST',url:'/api/v1/auth/login',headers:{origin:'https://samvev.test.invalid'},payload:{email,password}});assert.equal(response.statusCode,200,response.body);return{cookie:cookie(response),csrf:response.json().csrfToken as string};}
function icsDate(date:Date){return date.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');}
function validIcs(){const start=new Date(Date.now()+86400_000),end=new Date(start.getTime()+3600_000);return`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:synthetic-retained-event\r\nDTSTART:${icsDate(start)}\r\nDTEND:${icsDate(end)}\r\nSUMMARY:Synthetic retained event\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;}
async function due(connectionId:string){await pool.query('UPDATE calendar_connections SET next_sync_at=clock_timestamp() WHERE id=$1',[connectionId]);}
async function list(cookieHeader:string){const response=await app.inject({method:'GET',url:`/api/v1/households/${householdId}/calendar-connections`,headers:{cookie:cookieHeader}});assert.equal(response.statusCode,200,response.body);return response.json().connections as Array<any>;}

before(async()=>{
  keyDirectory=await mkdtemp(join(tmpdir(),'samvev-calendar-sync-errors-'));
  await migrate();await pool.query('TRUNCATE installations,pairing_requests,rate_limits RESTART IDENTITY CASCADE');
  transport=new SyntheticIcsTransport();transport.text=validIcs();const keyFile=join(keyDirectory,'key');service=new CalendarService(transport,new AiCredentialVault(keyFile));
  app=await buildApp({calendarTransport:transport,aiKeyFile:keyFile,runtimeConfig:{publicOrigin:'https://samvev.test.invalid',secureCookies:true,trustProxy:false}});
  const begin=await app.inject({method:'POST',url:'/api/v1/setup/begin',headers:{origin:'https://samvev.test.invalid'}});
  const claim=await app.inject({method:'POST',url:'/api/v1/setup/claim',headers:{origin:'https://samvev.test.invalid'},payload:{claimToken:begin.json().claimToken,owner:{displayName:'Synthetic sync owner',email:'sync-owner@test.invalid',password:'Synthetic-owner-password-42'},household:{name:'Synthetic sync household',timezone:'Europe/Oslo',locale:'nb'},preferences:{locale:'nb',theme:'system'}}});
  assert.equal(claim.statusCode,200,claim.body);ownerCookie=cookie(claim);ownerCsrf=claim.json().csrfToken;householdId=claim.json().householdId;
  for(const person of [
    {displayName:'Synthetic calendar manager',rolePreset:'household_admin',email:'sync-manager@test.invalid',password:'Synthetic-manager-password-42'},
    {displayName:'Synthetic calendar member',rolePreset:'member',email:'sync-member@test.invalid',password:'Synthetic-member-password-42'}
  ]){const created=await app.inject({method:'POST',url:`/api/v1/households/${householdId}/people`,headers:headers(ownerCookie,ownerCsrf),payload:{displayName:person.displayName,ageGroup:'adult',rolePreset:person.rolePreset,displayIds:[],login:{email:person.email,password:person.password,locale:'nb',theme:'system'}}});assert.equal(created.statusCode,201,created.body);}
  managerCookie=(await login('sync-manager@test.invalid','Synthetic-manager-password-42')).cookie;
  memberCookie=(await login('sync-member@test.invalid','Synthetic-member-password-42')).cookie;
});

after(async()=>{await app.close();await pool.end();await rm(keyDirectory,{recursive:true,force:true});});

test('scheduled ICS sync stores only safe failure details, scopes them to management, and clears them',async()=>{
  const priorLimit=process.env.SAMVEV_ICS_MAX_BYTES;process.env.SAMVEV_ICS_MAX_BYTES=String(5*1024*1024);
  try{
    const displayToken='synthetic-sync-error-display-token';
    const setup=(await pool.query<{id:string}>(`INSERT INTO display_setups(household_id,name,cards,card_order,all_sources,locale,theme) VALUES($1,'Synthetic error-safe setup','["external_items"]','["external_items"]',true,'nb','light') RETURNING id`,[householdId])).rows[0]!;
    const display=(await pool.query<{id:string}>(`INSERT INTO displays(household_id,name,locale,theme,privacy_mode,external_items_enabled,setup_id,credential_hash,credential_expires_at) VALUES($1,'Synthetic error-safe display','nb','light',false,true,$2,$3,clock_timestamp()+interval '1 hour') RETURNING id`,[householdId,setup.id,createHash('sha256').update(displayToken).digest('hex')])).rows[0]!;
    const created=await app.inject({method:'POST',url:`/api/v1/households/${householdId}/calendar-connections`,headers:headers(ownerCookie,ownerCsrf),payload:{provider:'ics',name:'Synthetic scheduled ICS',icsUrl:'https://calendar.test.invalid/feed.ics?token=synthetic-not-real'}});assert.equal(created.statusCode,201,created.body);
    let connection=created.json().connection,source=connection.sources[0];
    const enabled=await app.inject({method:'PATCH',url:`/api/v1/households/${householdId}/calendar-connections/${connection.id}/sources/${source.id}`,headers:headers(ownerCookie,ownerCsrf),payload:{expectedRevision:source.revision,enabled:true,bridgeKind:'direct',appliesTo:{household:true,personIds:[]},visibility:{household:true,personIds:[],displayIds:[display.id]}}});assert.equal(enabled.statusCode,200,enabled.body);connection=enabled.json().connection;source=connection.sources[0];
    assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:1,failed:0});
    const retainedBefore=(await pool.query<{count:number}>(`SELECT count(*)::int count FROM integration_items WHERE connection_id=(SELECT integration_connection_id FROM calendar_connections WHERE id=$1) AND status='active'`,[connection.id])).rows[0]!.count;assert.equal(retainedBefore,1);

    transport.text=`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-SYNTHETIC-PADDING:${'x'.repeat(5*1024*1024)}\r\nEND:VCALENDAR\r\n`;await due(connection.id);
    assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:0,failed:1});
    const failed=(await pool.query<{last_error_code:string;last_sync_error_details:any;last_sync_error_at:Date}>(`SELECT last_error_code,last_sync_error_details,last_sync_error_at FROM calendar_connections WHERE id=$1`,[connection.id])).rows[0]!;
    assert.equal(failed.last_error_code,'CALENDAR_ICS_TOO_LARGE');assert.ok(failed.last_sync_error_at instanceof Date);assert.deepEqual(failed.last_sync_error_details,{reason:'calendar_ics_response_too_large',observedBytes:Buffer.byteLength(transport.text),maxBytes:5*1024*1024});
    const ownerConnection=(await list(ownerCookie)).find((item)=>item.id===connection.id),managerConnection=(await list(managerCookie)).find((item)=>item.id===connection.id);assert.deepEqual(ownerConnection.lastSyncError,{failedAt:failed.last_sync_error_at.toISOString(),details:failed.last_sync_error_details});assert.deepEqual(managerConnection.lastSyncError,ownerConnection.lastSyncError);
    assert.equal((await list(memberCookie)).some((item)=>item.id===connection.id),false,'an unrelated ordinary member cannot list the source or its diagnostics');
    const displayHeaders={cookie:`samvev_display=${displayToken}`};
    for(const url of ['/api/v1/display/projection','/api/v1/display/activities/sources']){
      const projection=await app.inject({method:'GET',url,headers:displayHeaders});
      assert.equal(projection.statusCode,200,projection.body);
      for(const marker of ['lastSyncError','calendar_ics_response_too_large','observedBytes','maxBytes']){
        assert.equal(projection.body.includes(marker),false,`${url} must omit ${marker}`);
      }
    }
    const displayManagement=await app.inject({method:'GET',url:`/api/v1/households/${householdId}/calendar-connections`,headers:displayHeaders});
    assert.equal(displayManagement.statusCode,401);
    const retainedFailure=(await pool.query<{count:number;freshness:string}>(`SELECT count(*)::int count,metadata#>>'{calendar,freshness}' freshness FROM integration_items WHERE connection_id=(SELECT integration_connection_id FROM calendar_connections WHERE id=$1) AND status='active' GROUP BY metadata#>>'{calendar,freshness}'`,[connection.id])).rows[0]!;assert.deepEqual(retainedFailure,{count:retainedBefore,freshness:'stale'});

    transport.failure=new DomainError('CALENDAR_ICS_TOO_LARGE',413,{reason:'calendar_ics_response_too_large',declaredBytes:6*1024*1024,maxBytes:5*1024*1024,url:'https://must-not-persist.invalid/private',rawResponse:'must-not-persist'});await due(connection.id);assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:0,failed:1});
    const sanitized=(await pool.query<{last_sync_error_details:any}>('SELECT last_sync_error_details FROM calendar_connections WHERE id=$1',[connection.id])).rows[0]!.last_sync_error_details;assert.deepEqual(sanitized,{reason:'calendar_ics_response_too_large',declaredBytes:6*1024*1024,maxBytes:5*1024*1024});assert.equal(JSON.stringify(sanitized).includes('must-not-persist'),false);
    transport.failure=new DomainError('CALENDAR_ICS_TOO_LARGE',413,{reason:'calendar_ics_occurrence_limit',maxOccurrences:3000,observedBytes:999999,calendarContent:'must-not-persist'});await due(connection.id);assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:0,failed:1});assert.deepEqual((await pool.query('SELECT last_sync_error_details FROM calendar_connections WHERE id=$1',[connection.id])).rows[0].last_sync_error_details,{reason:'calendar_ics_occurrence_limit',maxOccurrences:3000});
    transport.failure=new DomainError('CALENDAR_ICS_TOO_LARGE',413,{reason:'calendar_ics_response_too_large',declaredBytes:'unsafe',maxBytes:5*1024*1024,rawResponse:'must-not-persist'});await due(connection.id);assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:0,failed:1});const missingDetails=(await list(ownerCookie)).find((item)=>item.id===connection.id);assert.ok(missingDetails.lastSyncError.failedAt);assert.equal(missingDetails.lastSyncError.details,null,'unsafe or incomplete details use the existing safe fallback');
    await pool.query(`UPDATE calendar_connections SET last_error_code='CALENDAR_SYNC_FAILED' WHERE id=$1`,[connection.id]);assert.equal((await list(ownerCookie)).find((item)=>item.id===connection.id).lastSyncError,null,'stale size details are hidden for an unrelated current error');

    transport.failure=undefined;transport.text=validIcs();await due(connection.id);assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:1,failed:0});const recovered=(await pool.query<{last_sync_error_details:null;last_sync_error_at:null}>('SELECT last_sync_error_details,last_sync_error_at FROM calendar_connections WHERE id=$1',[connection.id])).rows[0]!;assert.deepEqual(recovered,{last_sync_error_details:null,last_sync_error_at:null});assert.equal((await list(ownerCookie)).find((item)=>item.id===connection.id).lastSyncError,null);

    await pool.query(`UPDATE calendar_connections SET state='error',last_error_code='CALENDAR_ICS_TOO_LARGE',last_sync_error_details=$2,last_sync_error_at=clock_timestamp(),next_sync_at=clock_timestamp() WHERE id=$1`,[connection.id,JSON.stringify({reason:'calendar_ics_response_too_large',observedBytes:6*1024*1024,maxBytes:5*1024*1024})]);
    await pool.query(`UPDATE memberships SET capabilities=capabilities-'household.view' WHERE account_id=(SELECT owner_account_id FROM calendar_connections WHERE id=$1) AND household_id=$2`,[connection.id,householdId]);assert.deepEqual(await runCalendarSyncBatch(service),{claimed:1,succeeded:0,failed:1});
    const invalidated=(await pool.query('SELECT state,last_error_code,last_sync_error_details,last_sync_error_at FROM calendar_connections WHERE id=$1',[connection.id])).rows[0];assert.deepEqual(invalidated,{state:'expired',last_error_code:'CALENDAR_AUTHORIZATION_UNAVAILABLE',last_sync_error_details:null,last_sync_error_at:null});const managerAfterLoss=(await list(managerCookie)).find((item)=>item.id===connection.id);assert.equal(managerAfterLoss.lastSyncError,null);assert.equal(managerAfterLoss.errorCode,'CALENDAR_AUTHORIZATION_UNAVAILABLE');
  }finally{transport.failure=undefined;if(priorLimit===undefined)delete process.env.SAMVEV_ICS_MAX_BYTES;else process.env.SAMVEV_ICS_MAX_BYTES=priorLimit;}
});
