import { useRef, useState, type FormEvent } from 'react';
import { PLAN_PDF_MAX_BYTES } from '@samvev/contracts';
import { api, ApiError } from './api';
import { planKindLabel, type PlanKind } from './plan-presentation';
import { Dialog, ErrorNotice, Field, useI18n } from './ui';

type PersonChoice = {id:string; displayName:string};
const maxMiB = PLAN_PDF_MAX_BYTES / 1024 ** 2;

export function PlanUploadDialog({base,people,kinds,onClose,onSaved}:{
  base:string;
  people:PersonChoice[];
  kinds:PlanKind[];
  onClose:()=>void;
  onSaved:(duplicate:boolean)=>void;
}) {
  const {t,locale} = useI18n();
  const pending = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState<unknown>();

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(pending.current) return;
    const form = new FormData(event.currentTarget);
    const file = form.get('file');
    setError(undefined);
    if(!(file instanceof File) || file.size===0) {
      setError(new ApiError('VALIDATION_FAILED',422,{reason:'plan_pdf_invalid'}));
      return;
    }
    if(file.size>PLAN_PDF_MAX_BYTES) {
      setError(new ApiError('BAD_REQUEST',413,{reason:'plan_file_too_large'}));
      return;
    }
    if(!String(form.get('title')??'').trim()) form.delete('title');
    // The receiver needs the bytes, not a filename from the user's device.
    form.set('file',file,'plan.pdf');
    pending.current = true;
    setBusy(true);
    try {
      const result = await api<{duplicate:boolean}>(`${base}/plans`,'POST',form,{timeoutMs:75_000});
      onSaved(result.duplicate);
    } catch(cause) {
      setError(cause);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function errorText() {
    if(!(error instanceof ApiError)) return;
    switch(error.details?.reason) {
      case 'plan_pdf_invalid': return t('plansUploadBadFile');
      case 'plan_file_too_large': return t('plansUploadTooLarge',{size:maxMiB});
      case 'plan_household_quota_exceeded': return t('plansUploadQuota');
      case 'plan_file_already_used': return t('plansUploadConflict');
    }
    if(error.code==='OFFLINE') return t('plansUploadOffline');
    if(error.status===413) return t('plansUploadTooLarge',{size:maxMiB});
  }

  const message = errorText();
  return <Dialog title={t('plansUpload')} className="plan-upload-dialog" onClose={()=>{if(!pending.current)onClose()}}>
    <form onSubmit={submit} aria-busy={busy}>
      <fieldset className="form-stack" disabled={busy}>
        <Field label={t('plansUploadFile')} hint={t('plansUploadFileHint',{size:maxMiB})}>
          <input name="file" type="file" accept="application/pdf" required/>
        </Field>
        <Field label={t('plansSubject')}>
          <select name="subject" defaultValue="household" required>
            <option value="household">{t('plansEveryone')}</option>
            {people.map(person=><option key={person.id} value={person.id}>{person.displayName}</option>)}
          </select>
        </Field>
        <Field label={t('plansKind')}>
          <select name="kind" defaultValue="" required>
            <option value="" disabled>{t('plansKind')}</option>
            {kinds.map(kind=><option key={kind.id} value={kind.id}>{planKindLabel(kind,t,locale)}</option>)}
          </select>
        </Field>
        <Field label={t('plansUploadTitle')}>
          <input name="title" type="text" maxLength={160}/>
        </Field>
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>{t('cancel')}</button>
          <button type="submit" className="button primary" disabled={!kinds.length}>{t(busy?'plansUploadWorking':'plansUpload')}</button>
        </div>
      </fieldset>
    </form>
    {busy&&<p role="status">{t('plansUploadWorking')}</p>}
    {message?<p className="notice error" role="alert">{message}</p>:<ErrorNotice error={error}/>}
  </Dialog>;
}
