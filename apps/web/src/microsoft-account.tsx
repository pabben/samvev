import { useEffect, useState } from 'react';
import { api } from './api';
import type { MicrosoftReturn } from './microsoft-return';
import { formatDate } from './time';
import { ErrorNotice, Field, Submit, useAction, useI18n } from './ui';

type MicrosoftStatus = { available: boolean; linked: boolean; accountLabel: string | null; linkedAt: string | null };
export type MicrosoftOutcome = { status: 'signed_in' | 'linked' } | { error: unknown };
export async function completeMicrosoftReturn(result: MicrosoftReturn): Promise<MicrosoftOutcome> {
  if ('error' in result) return result;
  try { return await api<{ status: 'signed_in' | 'linked' }>('/auth/microsoft/complete', 'POST', result, { timeoutMs: 45_000 }); } catch (error) { return { error }; }
}

async function redirect(path: string, body: object) {
  const { authorizationUrl } = await api<{ authorizationUrl: string }>(path, 'POST', body);
  location.assign(authorizationUrl);
}
export const startMicrosoftLink = (currentPassword: string) => redirect('/me/microsoft/link', { currentPassword });

export function useMicrosoftAvailable() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    void api<{ available: boolean }>('/auth/microsoft').then(result => { if (active) setAvailable(result.available); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return available;
}

/** Microsoft's four-square mark, required next to the sign-in text. */
const MicrosoftMark = () => <svg width="20" height="20" viewBox="0 0 21 21" aria-hidden="true"><path fill="#f25022" d="M1 1h9v9H1z"/><path fill="#7fba00" d="M11 1h9v9h-9z"/><path fill="#00a4ef" d="M1 11h9v9H1z"/><path fill="#ffb900" d="M11 11h9v9h-9z"/></svg>;

export function MicrosoftSignIn({ outcome }: { outcome?: MicrosoftOutcome }) {
  const { t } = useI18n(), { run, busy, error } = useAction(), available = useMicrosoftAvailable();
  const problem = error ?? (outcome && 'error' in outcome ? outcome.error : undefined);
  return <>
    <ErrorNotice error={problem} />
    {available && <div className="microsoft-sign-in">
      <p className="microsoft-divider"><span>{t('microsoftOr')}</span></p>
      <button className="button microsoft-button" type="button" disabled={busy} aria-describedby="microsoft-sign-in-hint" onClick={() => void run(() => redirect('/auth/microsoft/start', {}))}><MicrosoftMark />{t('microsoftSignIn')}</button>
      <p className="field-hint" id="microsoft-sign-in-hint">{t('microsoftSignInHint')}</p>
    </div>}
  </>;
}

export function MicrosoftAccountSettings({ zone, outcome }: { zone: string; outcome?: MicrosoftOutcome }) {
  const { t, locale } = useI18n(), { run, busy, error, setError } = useAction();
  const [status, setStatus] = useState<MicrosoftStatus>(), [connecting, setConnecting] = useState(false), [confirmUnlink, setConfirmUnlink] = useState(false);
  const load = async () => setStatus(await api<MicrosoftStatus>('/me/microsoft'));
  useEffect(() => { void run(load).then(() => { if (outcome && 'error' in outcome) setError(outcome.error); }); }, []);
  if (!status) return <ErrorNotice error={error} />;
  if (!status.available && !status.linked) return null;
  return <section className="microsoft-account" aria-labelledby="microsoft-account-title">
    <h3 id="microsoft-account-title">{t('microsoftAccountTitle')}</h3>
    {outcome && 'status' in outcome && outcome.status === 'linked' && status.linked && <p role="status">{t('microsoftLinkedNow')}</p>}
    {status.linked ? <>
      <p>{t('microsoftLinked')}{status.accountLabel && <>: <strong data-review-private="microsoft-account">{status.accountLabel}</strong></>}</p>
      {status.linkedAt && <p className="field-hint">{t('microsoftLinkedAt', { date: formatDate(status.linkedAt, locale, zone, { dateStyle: 'medium' }) })}</p>}
      {confirmUnlink ? <><p>{t('microsoftUnlinkConfirm')}</p><div className="form-actions"><button className="button" type="button" onClick={() => setConfirmUnlink(false)}>{t('cancel')}</button><button className="button danger" type="button" disabled={busy} onClick={() => void run(async () => { await api('/me/microsoft', 'DELETE'); setConfirmUnlink(false); await load(); })}>{t('microsoftUnlink')}</button></div></>
        : <button className="button" type="button" onClick={() => setConfirmUnlink(true)}>{t('microsoftUnlink')}</button>}
    </> : <>
      <p className="field-hint">{t('microsoftLinkBody')}</p>
      <p className="field-hint">{t('microsoftOrganizationHint')}</p>
      {connecting ? <form className="form-stack" onSubmit={event => { event.preventDefault(); const password = String(new FormData(event.currentTarget).get('currentPassword') ?? ''); void run(() => startMicrosoftLink(password)); }}>
        <Field label={t('currentPassword')} hint={t('microsoftLinkPasswordHint')}><input name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} autoFocus /></Field>
        <Submit busy={busy} label={t('microsoftContinue')} />
      </form> : <button className="button" type="button" onClick={() => setConnecting(true)}>{t('microsoftLink')}</button>}
    </>}
    <ErrorNotice error={error} />
  </section>;
}
