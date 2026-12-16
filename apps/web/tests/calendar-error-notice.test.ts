import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

registerHooks({load(url,context,nextLoad){
 return /\.(svg|png|webp)$/.test(url)?{format:'module',source:`export default ${JSON.stringify(url.split('/').at(-1))}`,shortCircuit:true}:nextLoad(url,context);
}});
const {CalendarErrorNotice,CalendarConnectionSyncStatus,CalendarConnectionSyncSummary}=await import('../src/calendar-connections');
const {LocaleProvider}=await import('../src/ui');
const {ApiError}=await import('../src/api');
const {en}=await import('../src/locales/en');
const {nb}=await import('../src/locales/nb');

function render(locale:'en'|'nb',code:string,details?:Record<string,unknown>){
 return renderToStaticMarkup(createElement(LocaleProvider,{locale,children:createElement(CalendarErrorNotice,{error:new ApiError(code,413,details)})}));
}

test('occurrence limits retain their event-count explanation instead of becoming download errors',()=>{
 for(const locale of ['en','nb'] as const){
  const output=render(locale,'CALENDAR_ICS_TOO_LARGE',{reason:'calendar_ics_occurrence_limit',maxOccurrences:10000});
  assert.match(output,new RegExp(new Intl.NumberFormat(locale).format(10000)));
  assert.match(output,locale==='en'?/appointments in the selected time window/:/avtaler i det valgte tidsvinduet/);
  assert.doesNotMatch(output,/\{\w+\}|MiB/);
 }
});

test('numeric error details interpolate while missing or invalid details use complete fallback text',()=>{
 const cases=[
  ['CALENDAR_ICS_PARSE_TIMEOUT','calendar_ics_parse_timeout','maxParseMs',5000],
  ['CALENDAR_ICS_TOO_LARGE','calendar_ics_occurrence_limit','maxOccurrences',10000],
  ['CALENDAR_ICS_PARSE_LIMIT','calendar_ics_parser_memory_limit','maxHeapMb',128],
  ['CALENDAR_ICS_ACCESS_DENIED','calendar_ics_access_denied','httpStatus',403],
  ['CALENDAR_ICS_HTTP_ERROR','calendar_ics_http_error','httpStatus',502],
 ] as const;
 for(const locale of ['en','nb'] as const)for(const [code,reason,param,value] of cases){
  const output=render(locale,code,{reason,[param]:value});
  assert.match(output,new RegExp(new Intl.NumberFormat(locale).format(value)));
  assert.doesNotMatch(output,/\{\w+\}/);
  for(const missing of [undefined,NaN,Infinity,-1,'unknown']){
   const fallback=render(locale,code,{reason,[param]:missing});
   assert.doesNotMatch(fallback,/\{\w+\}|NaN|Infinity|unknown/);
   assert.ok(fallback.includes((locale==='en'?en:nb)[code]));
  }
 }
});

test('byte overflow notices distinguish received bytes, declared bytes, and absent measurements',()=>{
 for(const locale of ['en','nb'] as const){
  for(const details of [
   {reason:'calendar_ics_response_too_large',observedBytes:9*1048576,maxBytes:8*1048576},
   {reason:'calendar_ics_response_too_large',declaredBytes:9*1048576,maxBytes:8*1048576},
   {reason:'calendar_ics_response_too_large'},
   undefined,
  ]){
   const output=render(locale,'CALENDAR_ICS_TOO_LARGE',details);
   assert.doesNotMatch(output,/\{\w+\}/);
   if(details?.maxBytes){assert.match(output,/9 MiB/);assert.match(output,/8 MiB/);}
  }
 }
});

test("saved ICS sync status reuses the localized byte message and shows failure time, stale content and next step", () => {
 const failedAt="2026-12-08T10:00:12Z";
 for(const locale of ['nb','en'] as const){
  const strings=locale==='nb'?nb:en;
  for(const details of [
   {reason:'calendar_ics_response_too_large',observedBytes:9*1048576,maxBytes:8*1048576},
   {reason:'calendar_ics_response_too_large',declaredBytes:9*1048576,maxBytes:8*1048576},
   null,
  ] as const){
   const output=renderSyncStatus(locale,{failedAt,details});
   assert.match(output,/role="status"/);
   assert.match(output,new RegExp(`dateTime="${failedAt}"`,'i'));
   assert.ok(output.includes(strings.calendarSyncFailedAt));
   assert.ok(output.includes(strings.calendarStaleContent));
   assert.ok(output.includes(strings.calendarIcsDownloadNextStep));
   if(details){
    assert.match(output,/9 MiB/);
    assert.match(output,/8 MiB/);
    assert.match(output,'observedBytes' in details? /stoppet etter|was stopped after/ : /oppgir en totalstørrelse|declared a total size/);
   }else assert.ok(output.includes(strings.calendarIcsTooLargeFallback));
   assert.doesNotMatch(output,/\{\w+\}/);
  }
  const legacy=renderSyncStatus(locale,null,null);
  assert.ok(legacy.includes(strings.calendarIcsTooLargeFallback));
  assert.ok(!legacy.includes(strings.calendarStaleContent));
  assert.doesNotMatch(legacy,/<time|\{\w+\}/);

  const occurrence=renderSyncStatus(locale,{failedAt,details:{reason:'calendar_ics_occurrence_limit',maxOccurrences:10000}});
  assert.match(occurrence,locale==='en'?/appointments in the selected time window/:/avtaler i det valgte tidsvinduet/);
  assert.doesNotMatch(occurrence,/MiB|SAMVEV_ICS_MAX_BYTES|\{\w+\}/);
 }
});

function renderSyncStatus(
 locale:'nb'|'en',
 lastSyncError:import('../src/calendar-connection-types').CalendarConnection['lastSyncError'],
 lastSyncSucceededAt:string|null="2026-12-08T09:45:00Z",
){
 return renderToStaticMarkup(createElement(LocaleProvider,{locale,children:createElement(CalendarConnectionSyncStatus,{
  connection:{provider:'ics',state:'error',errorCode:'CALENDAR_ICS_TOO_LARGE',lastSyncError,lastSyncSucceededAt,sources:[{enabled:true}]},
  zone:'Europe/Oslo',
 })}));
}

test("connection summary prioritizes a failed attempt over an earlier successful sync", () => {
 const lastSyncSucceededAt="2026-12-08T09:45:00Z";
 for(const locale of ['nb','en'] as const){
  const strings=locale==='nb'?nb:en;
  const summary=(state:string,lastSuccess:string|null,errorCode:string|null=null)=>renderToStaticMarkup(createElement(LocaleProvider,{
   locale,children:createElement(CalendarConnectionSyncSummary,{connection:{state,errorCode,lastSyncSucceededAt:lastSuccess}}),
  }));
  for(const lastSuccess of [lastSyncSucceededAt,null]){
   const failed=summary('error',lastSuccess,'CALENDAR_ICS_TOO_LARGE');
   assert.ok(failed.includes(strings.calendarLatestSyncFailed));
   assert.ok(!failed.includes(strings.calendarSyncChecked));
   assert.ok(!failed.includes(strings.calendarSyncNotChecked));
  }
  const edited=summary('error',lastSyncSucceededAt,'CALENDAR_ICS_URL_CHANGED');
  assert.ok(edited.includes(strings.calendarFailed));
  assert.ok(!edited.includes(strings.calendarLatestSyncFailed));
  assert.ok(!edited.includes(strings.calendarSyncChecked));
  assert.ok(summary('connected',lastSyncSucceededAt).includes(strings.calendarSyncChecked));
  assert.ok(summary('setup',null).includes(strings.calendarSyncNotChecked));
 }
});

test('Home Assistant registry failure shows timestamp and stale data guidance without ICS instructions',()=>{
 const failedAt='2026-12-16T20:00:00Z';
 for(const locale of ['nb','en'] as const){
  const strings=locale==='nb'?nb:en;
  const output=renderToStaticMarkup(createElement(LocaleProvider,{locale,children:createElement(CalendarConnectionSyncStatus,{
   connection:{provider:'home_assistant',state:'error',errorCode:'CALENDAR_HA_REGISTRY_TOO_LARGE',sources:[{enabled:true}],
    lastSyncSucceededAt:'2026-12-05T15:42:00Z',lastSyncError:{failedAt,details:{reason:'calendar_ha_registry_too_large',maxBytes:16*1048576}}},
   zone:'Europe/Oslo',
  })}));
  assert.ok(output.includes(strings.CALENDAR_HA_REGISTRY_TOO_LARGE));
  assert.ok(output.includes(strings.calendarStaleContent));
  assert.match(output,/2026-12-16T20:00:00Z/);
  assert.doesNotMatch(output,/SAMVEV_ICS_MAX_BYTES|\{\w+\}/);
 }
});
