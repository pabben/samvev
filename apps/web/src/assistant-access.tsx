import {useEffect, useState} from 'react';
import {api} from './api';
import {formatDate} from './time';
import {Dialog, ErrorNotice, Loading, useAction, useI18n} from './ui';

const scopeLabels = {
  "mcp:people:read": "assistantScopePeople",
  "mcp:displays:read": "assistantScopeDisplays",
  "mcp:displays:setup:read": "assistantScopeSetups",
  "mcp:displays:layout:write": "assistantScopeLayout",
  "mcp:displays:appearance:write": "assistantScopeAppearance",
  "assistant:display-grants:write": "assistantScopeGrants",
  "assistant:plan-kinds:read": "assistantScopePlanKinds",
  "assistant:plan-kinds:write": "assistantScopeEditPlanKinds",
  "assistant:plans:upload": "assistantScopeUpload",
  "assistant:operations:read": "assistantScopeOperations"
} as const;

type AssistantKey = {
  id: string;
  name: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  scopes: string[];
};

export function AssistantAccess({householdId,zone}:{householdId:string;zone:string}) {
  const {t,locale}=useI18n();
  const {run,busy,error}=useAction();
  const [open,setOpen]=useState(false);
  const [keys,setKeys]=useState<AssistantKey[]>();
  const [loadError,setLoadError]=useState<unknown>();
  const [pending,setPending]=useState<AssistantKey>();
  const [notice,setNotice]=useState(false);
  const path=`/households/${householdId}/assistant-keys`;
  useEffect(()=>{
    if(!open)return;
    const request=new AbortController();
    setLoadError(undefined);
    void api<{keys:AssistantKey[]}>(path,'GET',undefined,{signal:request.signal})
      .then(result=>{if(!request.signal.aborted)setKeys(result.keys)})
      .catch(cause=>{if(!request.signal.aborted)setLoadError(cause)});
    return ()=>request.abort();
  },[open,path]);
  const revoke=()=>void run(async()=>{
    if(!pending)return;
    await api(`${path}/${pending.id}/revoke`,'POST');
    setKeys(existing=>existing?.map(key=>key.id===pending.id?{...key,revokedAt:new Date().toISOString()}:key));
    setPending(undefined);
    setNotice(true);
  });
  return <details className="surface-card assistant-access" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('assistantAccess')}</summary>
    <p>{t('assistantAccessIntro')}</p>
    <ErrorNotice error={loadError}/>
    {!keys&&!loadError&&open&&<Loading/>}
    {keys?.length===0&&<p>{t('assistantAccessEmpty')}</p>}
    <div role="status">{notice&&t('assistantAccessRevoked')}</div>
    {keys&&keys.length>0&&<ul className="plan-list">
      {keys.map(key=>{
        const expired=Date.parse(key.expiresAt)<=Date.now();
        return <li className="plan-row" key={key.id}>
          <div>
            <h3>{key.name}</h3>
            <p>{t(key.revokedAt?'revoked':expired?'expired':'active')}</p>
            <dl>
              <dt>{t('assistantAccessLastUsed')}</dt>
              <dd>{key.lastUsedAt?formatDate(key.lastUsedAt,locale,zone):t('assistantAccessUnused')}</dd>
              <dt>{t('assistantAccessExpires')}</dt>
              <dd>{formatDate(key.expiresAt,locale,zone)}</dd>
              <dt>{t('assistantAccessPermissions')}</dt>
              <dd>{key.scopes.map(scope=><span key={scope} className="assistant-scope">{Object.hasOwn(scopeLabels,scope)?t(scopeLabels[scope as keyof typeof scopeLabels]):scope}</span>)}</dd>
            </dl>
          </div>
          {!key.revokedAt&&!expired&&<button type="button" className="button danger" onClick={()=>{setNotice(false);setPending(key)}}>{t('assistantAccessRevoke')}</button>}
        </li>;
      })}
    </ul>}
    {pending&&<Dialog title={t('assistantAccessRevoke')} onClose={()=>{if(!busy)setPending(undefined)}}>
      <p>{t('assistantAccessConfirm',{name:pending.name})}</p>
      <ErrorNotice error={error}/>
      <div className="form-actions">
        <button type="button" className="button" disabled={busy} onClick={()=>setPending(undefined)}>{t('cancel')}</button>
        <button type="button" className="button danger" disabled={busy} onClick={revoke}>{t('assistantAccessRevoke')}</button>
      </div>
    </Dialog>}
  </details>;
}
