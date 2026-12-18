import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { Dialog, ErrorNotice, Field, useAction, useI18n } from './ui';

type DeviceAttempt = {
  deviceFlowToken: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
  intervalSeconds: number;
};
type DeviceResult =
  | { status: 'pending'; retryAfterSeconds: number }
  | { status: 'completed' | 'declined' | 'expired' };

export function CalendarDeviceDialog({ path, access, onClose, onComplete, onWeb }: {
  path: string;
  access?: 'write';
  onClose: () => void;
  onComplete: () => Promise<void>;
  onWeb?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { run, error, busy, setError } = useAction();
  const [attempt, setAttempt] = useState<DeviceAttempt>();
  const [status, setStatus] = useState<'declined' | 'expired'>();
  const [copied, setCopied] = useState(false);
  const startRequest = useRef<AbortController>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => () => startRequest.current?.abort(), []);

  const start = () => void run(async () => {
    startRequest.current?.abort();
    const request = new AbortController();
    startRequest.current = request;
    setStatus(undefined);
    setCopied(false);
    const next = await api<DeviceAttempt>(`${path}/start`, 'POST', access ? { access } : {}, { signal: request.signal });
    if (!request.signal.aborted) setAttempt(next);
  });

  useEffect(() => {
    if (!attempt) return;
    const deviceFlowToken = attempt.deviceFlowToken;
    const request = new AbortController();
    const expiresAt = Date.parse(attempt.expiresAt);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (seconds: number) => {
      timer = setTimeout(poll, Math.min(Math.max(1000, seconds * 1000), Math.max(0, expiresAt - Date.now())));
    };
    async function poll() {
      if (request.signal.aborted) return;
      if (Date.now() >= expiresAt) {
        setAttempt(undefined);
        setStatus('expired');
        return;
      }
      try {
        const result = await api<DeviceResult>(`${path}/poll`, 'POST', {
          deviceFlowToken,
        }, { signal: request.signal, timeoutMs: 45000 });
        if (request.signal.aborted) return;
        if (result.status === 'pending') {
          schedule(result.retryAfterSeconds);
          return;
        }
        if (result.status === 'completed') {
          await onCompleteRef.current();
          return;
        }
        setAttempt(undefined);
        setStatus(result.status);
      } catch (cause) {
        if (request.signal.aborted) return;
        setAttempt(undefined);
        setError(cause);
      }
    }
    schedule(attempt.intervalSeconds);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [attempt, path, setError]);

  const copy = () => void run(async () => {
    if (!attempt) return;
    try {
      await navigator.clipboard.writeText(attempt.userCode);
      setCopied(true);
    } catch {
      throw new ApiError('calendarMicrosoftDeviceCopyUnavailable');
    }
  });

  return <Dialog title={t('calendarMicrosoftDeviceTitle')} onClose={onClose}>
    <div className="form-stack">
      {access && <p>{t('calendarWriteConsentBody')}</p>}
      {attempt && <>
        <p>{t('calendarMicrosoftDeviceInstructions')} <strong>{attempt.verificationUri.replace('https://', '')}</strong></p>
        <div data-review-private="calendar-device-code">
          <Field label={t('calendarMicrosoftDeviceCode')}>
            <input readOnly value={attempt.userCode} onFocus={event => event.target.select()} />
          </Field>
        </div>
        <div className="form-actions">
          <button className="button" type="button" onClick={copy}>{t('calendarMicrosoftDeviceCopy')}</button>
          <a className="button primary" href={attempt.verificationUri} target="_blank" rel="noopener noreferrer">{t('calendarMicrosoftDeviceOpen')}</a>
        </div>
        <p role="status">{copied ? t('calendarCopied') : t('calendarMicrosoftDeviceWaiting')}</p>
      </>}
      {status && <p role="status">{t(status === 'declined' ? 'calendarMicrosoftDeviceDeclined' : 'calendarMicrosoftDeviceExpired')}</p>}
      <ErrorNotice error={error}/>
      <div className="form-actions">
        <button className="button" type="button" onClick={onClose}>{t('close')}</button>
        {!attempt && onWeb && <button className="button" type="button" disabled={busy} onClick={() => void run(onWeb)}>{t('calendarMicrosoftDeviceWeb')}</button>}
        {!attempt && <button className="button primary" type="button" disabled={busy} onClick={start}>{t(status ? 'calendarMicrosoftDeviceRetry' : 'calendarMicrosoftDeviceStart')}</button>}
      </div>
    </div>
  </Dialog>;
}
