import { useState } from 'react';
import { api } from './api';
import { Check, ErrorNotice, useAction, useI18n } from './ui';

export type PlanGrant = {revision:number; summaryRead:boolean; originalRead:boolean};
const defaultGrant:PlanGrant={revision:1,summaryRead:false,originalRead:false};

export function PlanDisplayGrant({householdId,displayId,grant,onChanged}:{
  householdId:string;displayId:string;grant?:PlanGrant|null;onChanged:()=>Promise<void>;
}) {
  const {t}=useI18n(),{run,busy,error}=useAction();
  const [saved,setSaved]=useState(grant??defaultGrant);
  const [draft,setDraft]=useState(grant??defaultGrant);
  const save=()=>void run(async()=>{
    const result=await api<PlanGrant>(`/households/${householdId}/displays/${displayId}/plan-grant`,'PATCH',{
      expectedRevision:saved.revision,summaryRead:draft.summaryRead,originalRead:draft.originalRead,
    });
    setSaved(result);
    setDraft(result);
    await onChanged();
  });
  return <fieldset className="form-stack" disabled={busy}>
    <legend>{t('plans')}</legend>
    <p className="field-hint">{t('plansDisplayGrantHint')}</p>
    <Check label={t('plansGrantSummary')} checked={draft.summaryRead} onChange={summaryRead=>setDraft({...draft,summaryRead,originalRead:summaryRead&&draft.originalRead})}/>
    <Check label={t('plansGrantOriginal')} checked={draft.originalRead} disabled={!draft.summaryRead} onChange={originalRead=>setDraft({...draft,originalRead})}/>
    <ErrorNotice error={error}/>
    <button className="button" type="button" disabled={saved.summaryRead===draft.summaryRead&&saved.originalRead===draft.originalRead} onClick={save}>{t('plansSaveAccess')}</button>
  </fieldset>;
}
