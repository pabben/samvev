import { useEffect, useState } from 'react';
import { api } from './api';
import { Dialog, ErrorNotice, Field, Loading, useAction, useI18n } from './ui';
import { planKindLabel, type PlanKind } from './plan-presentation';

type Kind = PlanKind & { nameNb:string; nameEn:string; retentionMonths:number|null; revision:number };
type Credential={id:string;name:string;revision:number;revokedAt:string|null};
type Inbox={ kinds:Kind[];uploadCredentials:Credential[];people:{id:string;displayName:string}[] };
const retentionChoices=[6,12,24,36,60];

export function PlanInboxAdmin({base,onChanged}:{base:string;onChanged:()=>void}) {
  const {t,locale}=useI18n(),{run,busy,error}=useAction();
  const path=`${base}/plan-inbox`;
  const [data,setData]=useState<Inbox>();
  const [name,setName]=useState('');
  const [kind,setKind]=useState({nameNb:'',nameEn:'',retentionMonths:12 as number|null});
  const [token,setToken]=useState<string>();
  const [revoke,setRevoke]=useState<Credential>();
  const [shorten,setShorten]=useState<{type:Kind;months:number}>();
  const [copy,setCopy]=useState<'copied'|'failed'>();
  const reload=async()=>setData(await api<Inbox>(path));
  useEffect(()=>{void run(reload)},[path]);
  const addKey=()=>void run(async()=>{
    const response=await api<{token:string}>(`${path}/upload-credentials`,'POST',{name:name.trim()});
    setToken(response.token);
    setName('');
    setCopy(undefined);
    await reload();
  });
  const revokeKey=()=>void run(async()=>{
    if(!revoke)return;
    await api(`${path}/upload-credentials/${revoke.id}/revoke`,'POST',{expectedRevision:revoke.revision});
    setRevoke(undefined);
    await reload();
  });
  const saveRetention=(type:Kind,value:number|null)=>void run(async()=>{
    await api(`${path}/kinds/${type.id}`,'PATCH',{
      expectedRevision:type.revision,nameNb:type.nameNb,nameEn:type.nameEn,retentionMonths:value,
    });
    setShorten(undefined);
    await reload();
    onChanged();
  });
  const addKind=()=>void run(async()=>{
    const key=`custom-${crypto.randomUUID().slice(0,12)}`;
    await api(`${path}/kinds`,'POST',{key,...kind});
    setKind({nameNb:'',nameEn:'',retentionMonths:12});
    await reload();
    onChanged();
  });
  const retentionOptions=(current?:number|null)=>[...new Set([...retentionChoices,...(current?[current]:[])])].sort((a,b)=>a-b).map(months=>
    <option key={months} value={months}>{t('plansMonths',{count:months})}</option>);
  const endpoint=new URL('/api/v1/plan-inbox',location.origin).toString();
  const curl=[
    `curl --fail-with-body '${endpoint}'`,
    '  -H "Authorization: Bearer ${SAMVEV_PLAN_TOKEN}"',
    '  -F "file=@synthetic-plan.pdf;type=application/pdf"',
    '  -F "subject=household"',
    `  -F "kind=${data?.kinds.find(type=>type.builtin)?.key??'ukeplan'}"`,
  ].join(' \\'+String.fromCharCode(10));
  return <div className="form-stack">
    <p>{t('plansAdminIntro')}</p>
    <ErrorNotice error={error}/>
    {!data?<Loading/>:<>
      <form className="form-stack" onSubmit={event=>{event.preventDefault();addKey()}}>
        <Field label={t('plansKeyName')}><input required value={name} maxLength={80} onChange={event=>setName(event.target.value)}/></Field>
        <button type="submit" className="button" disabled={busy||!name.trim()}>{t('plansCreateKey')}</button>
      </form>
      {data.uploadCredentials.filter(key=>!key.revokedAt).length>0&&<ul className="plan-list">
        {data.uploadCredentials.filter(key=>!key.revokedAt).map(key=><li className="plan-row" key={key.id}>
          <strong>{key.name}</strong><button type="button" className="button" onClick={()=>setRevoke(key)}>{t('plansRevokeKey')}</button>
        </li>)}
      </ul>}
      <details className="plans-shortcut">
        <summary>{t('plansShortcutTitle')}</summary>
        <ol className="wizard-steps">{['plansShortcutStep1','plansShortcutStep2','plansShortcutStep3','plansShortcutStep4'].map(key=>
          <li key={key}>{t(key as 'plansShortcutStep1')}</li>)}</ol>
        <Field label={t('plansEndpoint')}><input readOnly value={endpoint} onFocus={event=>event.target.select()}/></Field>
        <h3>{t('plansSubject')}</h3>
        <ul><li>{t('plansEveryone')} · <code>household</code></li>{data.people.map(person=><li key={person.id}>{person.displayName} · <code>{person.id}</code></li>)}</ul>
        <h3>{t('plansKind')}</h3>
        <ul>{data.kinds.map(type=><li key={type.id}>{planKindLabel(type,t,locale)} · <code>{type.key}</code></li>)}</ul>
        <h3>{t('plansCurl')}</h3>
        <pre><code>{curl}</code></pre>
      </details>
      <section className="form-stack">
        <h3>{t('plansRetention')}</h3>
        {data.kinds.map(type=><Field key={type.id} label={planKindLabel(type,t,locale)}>
          <select disabled={busy} value={type.retentionMonths??''} onChange={event=>{const value=event.target.value===''?null:Number(event.target.value);if(value!==null&&(type.retentionMonths===null||value<type.retentionMonths))setShorten({type,months:value});else saveRetention(type,value)}}>
            <option value="">{t('plansKeep')}</option>{retentionOptions(type.retentionMonths)}
          </select>
        </Field>)}
        <form className="form-stack" onSubmit={event=>{event.preventDefault();addKind()}}>
          <Field label={t('plansCustomKind')}><input required maxLength={80} value={kind.nameNb} onChange={event=>setKind({...kind,nameNb:event.target.value})}/></Field>
          <Field label={t('plansCustomKindEnglish')}><input required maxLength={80} value={kind.nameEn} onChange={event=>setKind({...kind,nameEn:event.target.value})}/></Field>
          <Field label={t('plansRetention')}><select value={kind.retentionMonths??''} onChange={event=>setKind({...kind,retentionMonths:event.target.value===''?null:Number(event.target.value)})}>
            <option value="">{t('plansKeep')}</option>{retentionOptions()}
          </select></Field>
          <button className="button" type="submit" disabled={busy||!kind.nameNb.trim()||!kind.nameEn.trim()}>{t('plansAddKind')}</button>
        </form>
      </section>
    </>}
    {token&&<Dialog title={t('plansCreateKey')} onClose={()=>setToken(undefined)}>
      <p>{t('plansKeyOnce')}</p>
      <div data-review-private="plan-upload-token"><Field label={t('plansCreateKey')}>
        <input readOnly value={token} onFocus={event=>event.target.select()}/>
      </Field></div>
      <div className="form-actions"><button type="button" className="button" onClick={()=>{if(!navigator.clipboard){setCopy('failed');return}void navigator.clipboard.writeText(token).then(()=>setCopy('copied'),()=>setCopy('failed'))}}>{t('plansCopyKey')}</button>
        <button type="button" className="button" onClick={()=>setToken(undefined)}>{t('close')}</button></div>
      {copy&&<p role="status">{t(copy==='copied'?'plansKeyCopied':'plansKeyCopyFailed')}</p>}
    </Dialog>}
    {shorten&&<Dialog title={t('plansRetention')} onClose={()=>setShorten(undefined)}>
      <p>{t('plansRetentionShorten',{name:planKindLabel(shorten.type,t,locale)})}</p><ErrorNotice error={error}/>
      <div className="form-actions">
        <button type="button" className="button" onClick={()=>setShorten(undefined)}>{t('cancel')}</button>
        <button type="button" className="button danger" disabled={busy} onClick={()=>saveRetention(shorten.type,shorten.months)}>{t('save')}</button>
      </div>
    </Dialog>}
    {revoke&&<Dialog title={t('plansRevokeKey')} onClose={()=>setRevoke(undefined)}>
      <p>{t('plansRevokeConfirm',{name:revoke.name})}</p><ErrorNotice error={error}/>
      <div className="form-actions"><button type="button" className="button" onClick={()=>setRevoke(undefined)}>{t('cancel')}</button>
        <button type="button" className="button danger" disabled={busy} onClick={revokeKey}>{t('plansRevokeKey')}</button></div>
    </Dialog>}
  </div>;
}
