import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError } from './api';
import { eventToForm, formToEvent, newEventForm, withStartDate, type CalendarEventDraft, type CalendarEventForm } from './calendar-writer-form';
import type { CalendarConnection, CalendarSource } from './calendar-connection-types';
import { Check, Dialog, ErrorNotice, Field, Loading, useAction, useI18n } from './ui';

type WritableCalendar = { sourceId: string; name: string; owned: boolean };
type EditableEvent = CalendarEventDraft & { sourceId: string; etag: string; recurring: boolean; blocked: 'calendar_event_has_participants' | 'calendar_event_not_editable' | null };
type SaveResult = { saved: true; snapshotUpdated: boolean };
type Target = { itemId?: string };
type CalendarWriter = { calendars: WritableCalendar[]; version: number; open: (target: Target) => void };

// Shared displays never mount the provider, so they have no editing controls.
const CalendarWriterContext = createContext<CalendarWriter | null>(null);
export const useCalendarWriter = () => useContext(CalendarWriterContext);

export function CalendarWriterProvider({ householdId, zone, enabled, refreshKey, children }: { householdId: string; zone: string; enabled: boolean; refreshKey: string; children: ReactNode }) {
  const { t } = useI18n();
  const [calendars, setCalendars] = useState<WritableCalendar[]>([]);
  const [target, setTarget] = useState<Target>();
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState(false);
  useEffect(() => { setCalendars([]); setTarget(undefined); setPending(false); }, [householdId, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    // Without this list the calendar is still readable; only the editing buttons are absent.
    void api<{ calendars: WritableCalendar[] }>(`/households/${householdId}/writable-calendars`).then(result => { if (active) setCalendars(result.calendars); }).catch(() => { if (active) setCalendars([]); });
    return () => { active = false; };
  }, [householdId, enabled, refreshKey]);
  const open = useCallback((next: Target) => { setPending(false); setTarget(next); }, []);
  const value = useMemo(() => ({ calendars, version, open }), [calendars, version, open]);
  const saved = (result: SaveResult) => { setTarget(undefined); setPending(!result.snapshotUpdated); setVersion(current => current + 1); };
  return <CalendarWriterContext.Provider value={value}>
    {children}
    {pending && <Dialog title={t('calendarEventSavedTitle')} onClose={() => setPending(false)}><p role="status">{t('calendarEventSavedPending')}</p><div className="form-actions"><button className="button primary" onClick={() => setPending(false)}>{t('close')}</button></div></Dialog>}
    {target && <CalendarEventDialog key={target.itemId ?? 'new'} path={`/households/${householdId}/calendar-events`} itemId={target.itemId} calendars={calendars} zone={zone} onClose={() => setTarget(undefined)} onSaved={saved} />}
  </CalendarWriterContext.Provider>;
}

function CalendarEventDialog({ path, itemId, calendars, zone, onClose, onSaved }: { path: string; itemId?: string; calendars: WritableCalendar[]; zone: string; onClose: () => void; onSaved: (result: SaveResult) => void }) {
  const { t } = useI18n(), { run, busy, error } = useAction();
  const [event, setEvent] = useState<EditableEvent>();
  const [form, setForm] = useState<CalendarEventForm | undefined>(() => itemId ? undefined : newEventForm(Date.now(), zone));
  const [sourceId, setSourceId] = useState(calendars[0]?.sourceId ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Repeating a create after a lost answer must not add the event twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const load = () => void run(async () => {
    const result = await api<{ event: EditableEvent }>(`${path}/${itemId}`, 'GET', undefined, { timeoutMs: 45_000 });
    setEvent(result.event); setSourceId(result.event.sourceId); setForm(eventToForm(result.event, zone)); setConfirmDelete(false);
  });
  useEffect(() => { if (itemId) load(); }, [itemId]);
  const save = () => void run(async () => {
    if (!form) return;
    const draft = formToEvent(form, zone, event);
    onSaved(event
      ? await api<SaveResult>(`${path}/${itemId}`, 'PATCH', { etag: event.etag, event: draft }, { timeoutMs: 45_000 })
      : await api<SaveResult>(path, 'POST', { sourceId, requestId, event: draft }, { timeoutMs: 45_000 }));
  });
  const remove = () => void run(async () => { onSaved(await api<SaveResult>(`${path}/${itemId}`, 'DELETE', { etag: event!.etag }, { timeoutMs: 45_000 })); });
  const set = (changes: Partial<CalendarEventForm>) => setForm(current => current && { ...current, ...changes });
  const stale = error instanceof ApiError && ['calendar_event_conflict', 'calendar_write_outcome_unknown'].includes(String(error.details?.reason));
  const calendarName = calendars.find(calendar => calendar.sourceId === sourceId)?.name;

  return <Dialog title={t(confirmDelete ? 'calendarEventDelete' : itemId ? 'calendarEventEdit' : 'calendarEventNew')} onClose={onClose}>
    {!form ? <div className="form-stack">{busy ? <Loading /> : <><ErrorNotice error={error} /><div className="form-actions"><button className="button" onClick={onClose}>{t('close')}</button><button className="button primary" onClick={load}>{t('retry')}</button></div></>}</div>
      : event?.blocked ? <div className="form-stack"><p><strong data-review-private="calendar-event-title">{event.title}</strong></p><p className="notice">{t(event.blocked)}</p><div className="form-actions"><button className="button primary" onClick={onClose}>{t('close')}</button></div></div>
      : confirmDelete ? <div className="form-stack" aria-busy={busy}>
        <p>{t(event?.recurring ? 'calendarEventDeleteOccurrence' : 'calendarEventDeleteConfirm')}</p>
        <p><strong data-review-private="calendar-event-title">{event?.title}</strong></p>
        <ErrorNotice error={error} />
        {stale && <button className="button" type="button" disabled={busy} onClick={load}>{t('calendarEventReload')}</button>}
        <div className="form-actions"><button className="button" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>{t('cancel')}</button><button className="button danger" type="button" disabled={busy} onClick={remove}>{t('calendarEventDelete')}</button></div>
      </div>
      : <form className="form-stack calendar-event-form" aria-busy={busy} onSubmit={submit => { submit.preventDefault(); save(); }}>
        {!itemId && calendars.length > 1
          ? <Field label={t('calendarEventCalendar')}><select value={sourceId} onChange={change => setSourceId(change.target.value)}>{calendars.map(calendar => <option key={calendar.sourceId} value={calendar.sourceId}>{calendar.name}</option>)}</select></Field>
          : calendarName && <p className="field-hint">{t('calendarEventCalendar')}: {calendarName}</p>}
        {event?.recurring && <p className="notice">{t('calendarEventOccurrenceOnly')}</p>}
        <Field label={t('calendarEventTitle')}><input value={form.title} required maxLength={255} autoComplete="off" onChange={change => set({ title: change.target.value })} /></Field>
        <Check label={t('hubAllDay')} checked={form.allDay} onChange={allDay => set({ allDay })} />
        <div className="calendar-event-times">
          <Field label={t('calendarEventStartDate')}><input type="date" required value={form.startDate} onChange={change => setForm(withStartDate(form, change.target.value))} /></Field>
          {!form.allDay && <Field label={t('calendarEventStartTime')}><input type="time" required value={form.startTime} onChange={change => set({ startTime: change.target.value })} /></Field>}
          <Field label={t('calendarEventEndDate')}><input type="date" required min={form.startDate} value={form.endDate} onChange={change => set({ endDate: change.target.value })} /></Field>
          {!form.allDay && <Field label={t('calendarEventEndTime')}><input type="time" required value={form.endTime} onChange={change => set({ endTime: change.target.value })} /></Field>}
        </div>
        <Field label={t('calendarEventLocation')}><input value={form.location} maxLength={500} autoComplete="off" onChange={change => set({ location: change.target.value })} /></Field>
        <p className="field-hint">{t('calendarEventSavedIn')}</p>
        <ErrorNotice error={error} />
        {stale && itemId && <button className="button" type="button" disabled={busy} onClick={load}>{t('calendarEventReload')}</button>}
        <div className="form-actions">
          {itemId && <button className="text-button danger-text" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>{t('calendarEventDelete')}</button>}
          <button className="button" type="button" onClick={onClose}>{t('cancel')}</button>
          <button className="button primary" disabled={busy}>{busy ? t('saving') : t('calendarEventSave')}</button>
        </div>
      </form>}
  </Dialog>;
}

/** Only the connection owner sees this. It is separate from who may read the calendar. */
export function CalendarWriteAccess({ connection, source, path, onConsent, onChanged }: { connection: CalendarConnection; source: CalendarSource; path: string; onConsent: () => Promise<void>; onChanged: (connection: CalendarConnection) => Promise<void> }) {
  const { t } = useI18n(), { run, busy, error } = useAction();
  const access = source.writeAccess;
  if (!access) return null;
  const update = (enabled: boolean, allowMembers: boolean) => void run(async () => {
    const result = await api<{ connection: CalendarConnection }>(`${path}/write-access`, 'PATCH', { expectedRevision: source.revision, enabled, allowMembers });
    await onChanged(result.connection);
  });
  return <fieldset className="calendar-write-access" aria-busy={busy}><legend>{t('calendarWriteTitle')}</legend>
    <p className="field-hint">{t('calendarWriteBody')}</p>
    {!source.enabled ? <p className="field-hint">{t('calendar_write_source_inactive')}</p>
      : !access.calendarEditable ? <p className="field-hint">{t('calendar_write_source_read_only')}</p>
      : !access.consented ? <><p>{t('calendarWriteConsentBody')}</p><p className="field-hint">{t('microsoftOrganizationHint')}</p><button className="button" type="button" disabled={busy || connection.state === 'awaiting_consent'} onClick={() => void run(onConsent)}>{t('calendarWriteConsentAction')}</button></>
      : <><Check label={t('calendarWriteEnable')} checked={access.enabled} onChange={enabled => update(enabled, enabled && access.allowMembers)} />
        {access.enabled && <><Check label={t('calendarWriteMembers')} checked={access.allowMembers} onChange={allowMembers => update(true, allowMembers)} /><p className="field-hint">{t('calendarWriteMembersHint')}</p></>}</>}
    <ErrorNotice error={error} />
  </fieldset>;
}
