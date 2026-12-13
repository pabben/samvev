import { useState } from 'react';
import type { TranslationKey } from './locales/en';
import { Dialog, Icon, useI18n } from './ui';
import { PlanPdfViewer } from './plan-pdf-viewer';

export type PlanKind = { id:string; key:string; name?:string; nameNb?:string; nameEn?:string; builtin:boolean; retentionMonths?:number|null };
export type PlanSummary = {
  id:string;
  revision:number;
  title:string;
  kind:PlanKind;
  subject:{ scope:'household'|'person'; personId?:string; displayName?:string };
  status:'pending'|'processing'|'ready'|'failed';
  current:boolean;
  period:{ from:string; to:string; weekNumber:number|null; source:'document'|'fallback' }|null;
  summary:string|null;
  reminders:{ date:string; label:string; time?:string|null; place?:string|null }[];
  originalAvailable:boolean;
  originalUrl?:string;
  createdAt:string;
  processedAt:string|null;
  retentionUntil:string|null;
};
export type DisplayPlans = { items:PlanSummary[]; originalsAllowed:boolean; householdDate:string; nextHouseholdDate:string; selectionTag?:string };
type PlanTranslator=ReturnType<typeof useI18n>['t'];

const builtin:Record<string,TranslationKey>={
  week:'plansWeek',weekly:'plansWeek',ukeplan:'plansWeek',training:'plansTraining',trening:'plansTraining',
  match:'plansMatch',kamp:'plansMatch',other:'plansOther',annet:'plansOther',
};
export function planKindLabel(kind:PlanKind,t:PlanTranslator,locale="nb") {
  const label=kind.builtin?builtin[kind.key]:undefined;
  return label?t(label):(locale==='en'?kind.nameEn:kind.nameNb)??kind.name??kind.key;
}
export function planSubjectLabel(subject:PlanSummary['subject'],t:PlanTranslator) {
  return subject.scope==='household'?t('plansEveryone'):(subject.displayName??t('plansSubject'));
}
export function planDate(value:string,locale:string) {
  return new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value.slice(0,10)+'T12:00:00Z'));
}

export function PlanDocument({plan,url,onClose,download}:{
  plan:PlanSummary;url:string;onClose:()=>void;download?:string;
}) {
  const {t}=useI18n();
  return <Dialog title={plan.title} className="plan-document" wide onClose={onClose}>
    <nav className="form-actions" aria-label={t('plansOpen')}>
      <a className="button" href={url} target="_blank" rel="noopener noreferrer">{t('plansOpenTab')}</a>
      {download&&<a className="button" href={download} download>{t('plansDownload')}</a>}
    </nav>
    <PlanPdfViewer url={url}/>
  </Dialog>;
}

export function PlanStatus({plan}:{plan:PlanSummary}) {
  const {t}=useI18n();
  if(plan.status==='pending'||plan.status==='processing')return <p className="field-hint">{t('plansPending')}</p>;
  if(plan.status==='failed')return <p className="field-hint">{t('plansUnreadable')}</p>;
  if(!plan.reminders.length)return <p className="field-hint">{t('plansNoReminders')}</p>;
  return null;
}

function visibleReminders(plan:PlanSummary,today?:string,tomorrow?:string) {
  return plan.reminders.filter(item=>!today||item.date===today||item.date===tomorrow);
}

export function PlanRows({items,originalUrl,compact=false,today,tomorrow}:{
  items:PlanSummary[];originalUrl?:(plan:PlanSummary)=>string|undefined;compact?:boolean; today?:string; tomorrow?:string;
}) {
  const {t,locale}=useI18n();
  const [document,setDocument]=useState<PlanSummary>();
  const url=document&&items.some(item=>item.id===document.id&&item.originalAvailable)
    ?originalUrl?.(document):undefined;
  return <>
    <ul className="plan-list">{items.map(plan=>{
      const period=plan.period?plan.period.from===plan.period.to
        ?planDate(plan.period.from,locale)
        :`${planDate(plan.period.from,locale)} – ${planDate(plan.period.to,locale)}`:null;
      const original=plan.originalAvailable&&originalUrl?.(plan);
      const reminders=visibleReminders(plan,today,tomorrow);
      return <li key={plan.id} className="plan-row">
        <div>
          <h3>{plan.title}</h3>
          <p className="field-hint">{planSubjectLabel(plan.subject,t)} · {planKindLabel(plan.kind,t,locale)}{period&&` · ${period}`}</p>
          {!plan.current&&plan.period&&!compact&&<p className="field-hint">{t('plansPrevious')}</p>}
          {plan.period?.source==='fallback'&&<p className="field-hint">{t('plansAssumed')}</p>}
          <PlanStatus plan={plan}/>
          {reminders.length>0&&<ul className="plan-reminders">{(compact?reminders.slice(0,4):reminders).map((item,index)=>
            <li key={`${item.date}-${index}`}><time dateTime={item.date}>{item.date===today?t('hubToday'):item.date===tomorrow?t('hubTomorrow'):planDate(item.date,locale)}</time>
              <span>{item.time&&<strong>{item.time} </strong>}{item.label}{item.place&&` · ${item.place}`}</span></li>)}</ul>}
        </div>
        {original&&<button type="button" className="button" onClick={()=>setDocument(plan)}>
          <Icon name="document"/>{t('plansOpen')}
        </button>}
      </li>;
    })}</ul>
    {document&&url&&<PlanDocument plan={document} url={url} onClose={()=>setDocument(undefined)}/>}
  </>;
}

export function DisplayPlanCard({plans,originalUrl}:{
  plans:DisplayPlans;originalUrl?:(plan:PlanSummary)=>string|undefined;
}) {
  const {t}=useI18n();
  const {items,householdDate,nextHouseholdDate}=plans;
  const [more,setMore]=useState(false);
  const shown=items.slice(0,3);
  const hasMore=items.length>shown.length||shown.some(plan=>visibleReminders(plan,householdDate,nextHouseholdDate).length>4);
  if (!shown.length) return null;
  return <section className="surface-card display-plan-card">
    <h2>{t('plans')}</h2>
    <PlanRows items={shown} originalUrl={originalUrl} today={householdDate} tomorrow={nextHouseholdDate} compact/>
    {hasMore&&<button className="button" type="button" onClick={()=>setMore(true)}>{t('plansViewAll')}</button>}
    {more&&<Dialog title={t('plansCurrent')} wide onClose={()=>setMore(false)}>
      <PlanRows items={items} originalUrl={originalUrl} today={householdDate} tomorrow={nextHouseholdDate}/>
    </Dialog>}
  </section>;
}
