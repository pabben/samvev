import assert from 'node:assert/strict';
import test from 'node:test';
import {DefaultCalendarTransport} from './service.ts';
import type {ProviderRuntimeConfig} from './provider-config.ts';

const runtime:ProviderRuntimeConfig={provider:'microsoft',source:'database',revision:1,clientIdHash:'synthetic-client-hash',clientId:'synthetic-public-client',tenant:'common'};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const requestUrl=(input:string|URL|Request)=>input instanceof Request?input.url:String(input);

test('Microsoft device-code transport uses public-client scopes and ignores unused tenant-specific ID-token claims',async()=>{
  const originalFetch=globalThis.fetch,requests:Array<{url:string;body:string}>=[];
  globalThis.fetch=(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=requestUrl(input),body=String(init?.body??'');requests.push({url,body});
    if(url.endsWith('/devicecode'))return json({device_code:'synthetic-device-code',user_code:'ABCD-EFGH',verification_uri:'https://www.microsoft.com/devicelogin',expires_in:900,interval:5});
    if(url.endsWith('/token'))return json({token_type:'Bearer',access_token:'synthetic-access-token',refresh_token:'synthetic-refresh-token',expires_in:3600,scope:'openid email offline_access User.Read Calendars.Read',id_token:'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJodHRwczovL2xvZ2luLm1pY3Jvc29mdG9ubGluZS5jb20vc3ludGhldGljLXRlbmFudC92Mi4wIn0.signature'});
    if(url==='https://graph.microsoft.com/oidc/userinfo')return json({sub:'synthetic-stable-subject',email:'device@test.invalid'});
    throw new Error(`unexpected synthetic provider request: ${url}`);
  }) as typeof fetch;
  try{
    const transport=new DefaultCalendarTransport(),authorization=await transport.startDeviceCode(runtime);
    assert.deepEqual(authorization,{deviceCode:'synthetic-device-code',userCode:'ABCD-EFGH',verificationUri:'https://www.microsoft.com/devicelogin',expiresIn:900,intervalSeconds:5});
    const started=new URLSearchParams(requests[0]!.body);assert.equal(started.get('client_id'),'synthetic-public-client');assert.deepEqual(new Set(started.get('scope')!.split(' ')),new Set(['openid','email','offline_access','User.Read','Calendars.Read']));
    const completed=await transport.pollDeviceCode(authorization.deviceCode,runtime);assert.equal(completed.status,'completed');if(completed.status!=='completed')return;
    assert.equal(completed.tokens.providerSubject,'synthetic-stable-subject');assert.equal(completed.tokens.refreshToken,'synthetic-refresh-token');assert.ok(requests.some((request)=>request.url==='https://graph.microsoft.com/oidc/userinfo'));
    const tokenRequest=requests.find((request)=>request.url.endsWith('/token'))!;const tokenBody=new URLSearchParams(tokenRequest.body);assert.equal(tokenBody.get('grant_type'),'urn:ietf:params:oauth:grant-type:device_code');assert.equal(tokenBody.get('client_secret'),null);
  }finally{globalThis.fetch=originalFetch;}
});

test('Microsoft device-code transport maps provider terminal and backoff responses',async()=>{
  const originalFetch=globalThis.fetch;
  try{
    const transport=new DefaultCalendarTransport();
    for(const [providerError,expected] of [['authorization_declined','declined'],['expired_token','expired'],['slow_down','slow_down'],['authorization_pending','pending']] as const){
      globalThis.fetch=(async()=>json({error:providerError,error_description:'Synthetic provider response'},400)) as typeof fetch;
      assert.deepEqual(await transport.pollDeviceCode('synthetic-device-code',runtime),{status:expected});
    }
  }finally{globalThis.fetch=originalFetch;}
});
