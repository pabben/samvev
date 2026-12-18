import { DomainError } from '@samvev/core';

/** Bounded requests to fixed provider endpoints. Errors never include provider bodies. */
export const PROVIDER_JSON_MAX_BYTES=1024*1024;
export const PROVIDER_TOKEN_MAX_BYTES=256*1024;
export const PROVIDER_IDENTITY_MAX_BYTES=64*1024;

export function invalidProviderResponse():DomainError{return new DomainError('MONITOR_SOURCE_UNAVAILABLE',502,{reason:'calendar_provider_response_invalid'});}
export function boundedString(value:unknown,max:number,{optional=false}:{optional?:boolean}={}):string|undefined{
  if(value===undefined||value===null){if(optional)return undefined;throw invalidProviderResponse();}
  if(typeof value!=='string'||value.length===0||value.length>max)throw invalidProviderResponse();
  return value;
}
export async function boundedResponseText(response:Response,maxBytes:number):Promise<{text:string;bytes:number}>{
  const declared=response.headers.get('content-length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maxBytes))throw new DomainError('MONITOR_SOURCE_TOO_LARGE',413,{reason:'calendar_provider_response_too_large'});
  if(!response.body){return{text:'',bytes:0};}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
  try{
    while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>maxBytes){await reader.cancel();throw new DomainError('MONITOR_SOURCE_TOO_LARGE',413,{reason:'calendar_provider_response_too_large'});}chunks.push(next.value);}
  }finally{reader.releaseLock();}
  return{text:Buffer.concat(chunks.map((chunk)=>Buffer.from(chunk)),bytes).toString('utf8'),bytes};
}
export async function jsonRequest(url:string,init:RequestInit,maxBytes=PROVIDER_JSON_MAX_BYTES,context:'resource'|'token'='resource'):Promise<{body:Record<string,any>;bytes:number}>{
  let response:Response;try{response=await fetch(url,{...init,signal:AbortSignal.timeout(15_000)});}catch{throw new DomainError('MONITOR_SOURCE_UNAVAILABLE',502,{reason:'calendar_provider_unavailable'});}
  let payload:{text:string;bytes:number};try{payload=await boundedResponseText(response,maxBytes);}catch(error){if(error instanceof DomainError)throw error;throw new DomainError('MONITOR_SOURCE_UNAVAILABLE',502,{reason:'calendar_provider_unavailable'});}let body:unknown;
  try{body=JSON.parse(payload.text);}catch{throw new DomainError('MONITOR_SOURCE_UNAVAILABLE',502,{reason:response.ok?'calendar_provider_response_invalid':'calendar_provider_unavailable',httpStatus:response.status});}
  if(!response.ok){
    const providerCode=body&&typeof body==='object'&&!Array.isArray(body)&&typeof (body as Record<string,unknown>).error==='string'?String((body as Record<string,unknown>).error):'';
    if(context==='token'&&providerCode==='invalid_grant')throw new DomainError('CONFLICT',409,{reason:'calendar_reauthorization_required'});
    if(context==='token'&&['invalid_client','unauthorized_client','invalid_scope'].includes(providerCode))throw new DomainError('AI_CONFIGURATION_INVALID',422,{reason:'calendar_client_configuration_invalid'});
    if(context==='resource'&&response.status===401)throw new DomainError('CONFLICT',409,{reason:'calendar_reauthorization_required'});
    throw new DomainError('MONITOR_SOURCE_UNAVAILABLE',502,{reason:'calendar_provider_unavailable',httpStatus:response.status});
  }
  if(!body||typeof body!=='object'||Array.isArray(body))throw invalidProviderResponse();return{body:body as Record<string,any>,bytes:payload.bytes};
}
