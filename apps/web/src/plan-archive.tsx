import { useEffect, useState } from 'react';
import { api } from './api';
import { Dialog, ErrorNotice, Field, Loading, useAction, useI18n } from './ui';
import { planDate, planKindLabel, planSubjectLabel, PlanDocument, PlanRows, PlanStatus, type PlanKind, type PlanSummary } from './plan-presentation';
import { PlanInboxAdmin } from './plan-inbox-admin';
import { PlanUploadDialog } from './plan-upload';

type PersonChoice = {id:string; displayName:string};
type PlanList = {plans:PlanSummary[]; nextCursor:string|null; kinds?:PlanKind[]};
const emptyFilters={subject:'',kind:'',from:'',to:''};

export function PlanArchive({householdId,people,canManage,today}:{
  householdId:string; people:PersonChoice[]; canManage:boolean; today:string;
}) {
  const {t,locale}=useI18n(),{run,busy,error}=useAction();
  const base=`/households/${householdId}`;
  const [draft,setDraft]=useState(emptyFilters);
  const [filters,setFilters]=useState(emptyFilters);
  const [list,setList]=useState<PlanList>();
  const [kinds,setKinds]=useState<PlanKind[]>([]);
  const [loadError,setLoadError]=useState<unknown>();
  const [version,setVersion]=useState(0);
  const [choice,setChoice]=useState<PlanSummary>();
  const [document,setDocument]=useState<PlanSummary>();
  const [setup,setSetup]=useState(false);
  const [upload,setUpload]=useState(false);
  const [uploadResult,setUploadResult]=useState<"saved" | "duplicate">();
  useEffect(()=>{
    const request=new AbortController();
    setLoadError(undefined);
    setList(undefined);
    const query=new URLSearchParams();
    Object.entries(filters).forEach(([name,value])=>{if(value)query.set(name,value)});
    void api<PlanList>(`${base}/plans?${query}`,'GET',undefined,{signal:request.signal}).then(value=>{
      if(!request.signal.aborted){
        setList(value);
        setKinds(value.kinds??Array.from(new Map(value.plans.map(plan=>[plan.kind.id,plan.kind])).values()));
      }
    }).catch(cause=>{if(!request.signal.aborted)setLoadError(cause)});
    return ()=>request.abort();
  },[base,filters,version]);
  const next=()=>void run(async()=>{
    if(!list?.nextCursor)return;
    const query=new URLSearchParams({cursor:list.nextCursor});
    Object.entries(filters).forEach(([name,value])=>{if(value)query.set(name,value)});
    const page=await api<PlanList>(`${base}/plans?${query}`);
    setList({...page,plans:[...list.plans,...page.plans]});
  });
  const remove=()=>void run(async()=>{
    if(!choice)return;
    await api(`${base}/plans/${choice.id}`,'DELETE',{expectedRevision:choice.revision});
    setChoice(undefined);
    setVersion(value=>value+1);
  });
  const original=(plan:PlanSummary)=>`/api/v1${base}/plans/${plan.id}/original`;
  const latest=list?.plans.filter(plan=>plan.current&&plan.period&&plan.period.from<=today&&today<=plan.period.to)??[];
  return <section className="plans-page">
    <header className="section-heading plans-heading">
      <div><h1>{t('plans')}</h1><p>{t('plansMoreHint')}</p></div>
      {canManage&&<button type="button" className="button primary" disabled={!kinds.length} onClick={()=>{setUploadResult(undefined);setUpload(true)}}>{t('plansUpload')}</button>}
    </header>
    <div role="status" className="plan-upload-status">
      {uploadResult&&<p>{t(uploadResult==='duplicate'?'plansUploadDuplicate':'plansUploadSaved')}{Object.values(filters).some(Boolean)&&` ${t('plansUploadFiltersApply')}`}</p>}
    </div>
    {canManage&&upload&&<PlanUploadDialog key={base} base={base} people={people} kinds={kinds}
      onClose={()=>setUpload(false)} onSaved={duplicate=>{
        setUpload(false);setUploadResult(duplicate?'duplicate':'saved');setVersion(value=>value+1);
      }}/>}
    {canManage&&<details className="surface-card plans-setup" onToggle={event=>setSetup(event.currentTarget.open)}>
      <summary>{t('plansAdmin')}</summary>
      {setup&&<PlanInboxAdmin base={base} onChanged={()=>setVersion(value=>value+1)}/>}
    </details>}
    {latest.length>0&&<section className="surface-card">
      <h2>{t('plansCurrent')}</h2><PlanRows items={latest.slice(0,6)} originalUrl={original}/>
    </section>}
    <section className="surface-card">
      <h2>{t('plansArchive')}</h2>
      <form className="plan-filters" onSubmit={event=>{event.preventDefault();setFilters({...draft})}}>
        <Field label={t('plansSubject')}><select value={draft.subject} onChange={event=>setDraft({...draft,subject:event.target.value})}>
          <option value="">{t('plansAllPeople')}</option><option value="household">{t('plansEveryone')}</option>
          {people.map(person=><option key={person.id} value={person.id}>{person.displayName}</option>)}
        </select></Field>
        <Field label={t('plansKind')}><select value={draft.kind} onChange={event=>setDraft({...draft,kind:event.target.value})}>
          <option value="">{t('plansAllKinds')}</option>
          {kinds.map(kind=><option key={kind.id} value={kind.id}>{planKindLabel(kind,t,locale)}</option>)}
        </select></Field>
        <Field label={t('plansFrom')}><input type="date" value={draft.from} onChange={event=>setDraft({...draft,from:event.target.value})}/></Field>
        <Field label={t('plansUntil')}><input type="date" min={draft.from||undefined} value={draft.to} onChange={event=>setDraft({...draft,to:event.target.value})}/></Field>
        <button className="button" type="submit">{t('plansFilter')}</button>
      </form>
      <ErrorNotice error={loadError??error}/>
      {!list&&!loadError?<Loading/>:list?.plans.length===0?<p>{t('plansEmpty')}</p>:null}
      {list&&<ul className="plan-list">{list.plans.map(plan=><li className="plan-row" key={plan.id}>
        <div>
          <h3>{plan.title}</h3>
          <p className="field-hint">{planSubjectLabel(plan.subject,t)} · {planKindLabel(plan.kind,t,locale)}{plan.period&&` · ${planDate(plan.period.from,locale)} – ${planDate(plan.period.to,locale)}`}</p>
          {plan.retentionUntil&&<p className="field-hint">{t('plansExpires',{date:planDate(plan.retentionUntil,locale)})}</p>}
          {!plan.current&&plan.period&&<p className="field-hint">{t('plansPrevious')}</p>}
          {plan.period?.source==='fallback'&&<p className="field-hint">{t('plansAssumed')}</p>}
          <PlanStatus plan={plan}/>
          {plan.summary&&<p>{plan.summary}</p>}
        </div>
        <div className="form-actions">
          {plan.originalAvailable&&<><button type="button" className="button" onClick={()=>setDocument(plan)}>{t('plansOpen')}</button>
            <a className="button" href={original(plan)} download>{t('plansDownload')}</a></>}
          {canManage&&<button type="button" className="button" onClick={()=>setChoice(plan)}>{t('plansDelete')}</button>}
        </div>
      </li>)}</ul>}
      {list?.nextCursor&&<button type="button" className="button" disabled={busy} onClick={next}>{t('plansMoreResults')}</button>}
    </section>
    {document&&<PlanDocument plan={document} url={original(document)} download={original(document)} onClose={()=>setDocument(undefined)}/>}
    {choice&&<Dialog title={t('plansDelete')} onClose={()=>setChoice(undefined)}>
      <p>{t('plansDeleteConfirm',{title:choice.title})}</p><ErrorNotice error={error}/>
      <div className="form-actions">
        <button className="button" type="button" onClick={()=>setChoice(undefined)}>{t('cancel')}</button>
        <button className="button danger" type="button" disabled={busy} onClick={remove}>{t('plansDelete')}</button>
      </div>
    </Dialog>}
  </section>;
}
