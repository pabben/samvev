import { SubjectEditor } from "./person-tasks";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import type { Display, MonitorExecution, MonitorRunResult, MonitorSource, MonitorTask, Person } from "./types";
import type { TranslationKey } from "./locales/en";
import { Field, Icon, Loading, useI18n } from "./ui";
import { formatDate } from "./time";
import { isWeatherSource, locationCandidates, monitorPresentationUpdateBody, monitorResultNotice, monitorResultNoticeKey, monitorValidationIssues, placeLabel, selectableDisplays, shouldShowAnswerEvidence, taskErrorKey, withoutRevokedDisplays } from "./monitor-presentation";

interface Draft {
  name: string; instruction: string; sourceUrl: string;
  checkIntervalMinutes: number; noticeDaysBefore: number; noticeLocalTime: string;
  personIds: string[]; displayIds: string[]; subjectIds:string[];
}
type Action = 'interpret' | 'approve' | 'pause' | 'resume' | 'test' | 'run' | 'smarter' | 'quality';
type PresentationKind = 'school' | null;
type MonitorPresentation = { kind: PresentationKind; schoolEndLocalTime: string | null; revision: number };
type PresentationDraft = { taskId: string; kind: PresentationKind; schoolEndLocalTime: string; revision: number; conflict: boolean };
const presentationPath = (householdId: string, taskId: string) => `/households/${householdId}/monitors/${taskId}/presentation`;

const empty = (displays: Display[]): Draft => ({ name: '', instruction: '', sourceUrl: '', checkIntervalMinutes: 1440, noticeDaysBefore: 1, noticeLocalTime: '18:00', subjectIds:[], personIds: [], displayIds: selectableDisplays(displays).slice(0, 1).map((display) => display.id) });
const fromTask = (task: MonitorTask, displays: Display[]): Draft => ({ name: task.name, instruction: task.instruction, sourceUrl: task.sourceUrl ?? '', checkIntervalMinutes: task.checkIntervalMinutes, noticeDaysBefore: task.noticeDaysBefore, noticeLocalTime: task.noticeLocalTime, personIds: task.targets.personIds, displayIds: withoutRevokedDisplays(task.targets.displayIds, displays), subjectIds:task.subjects.personIds });


export function MonitorsPanel({ householdId, timezone, people, displays, initialPersonId, initialTaskId }: { householdId: string; timezone: string; people: Person[]; displays: Display[];initialPersonId?:string;initialTaskId?:string }) {
  const { t, locale } = useI18n();
  const base = `/households/${householdId}/monitors`;
  const [tasks, setTasks] = useState<MonitorTask[]>();
  const [editing, setEditing] = useState<MonitorTask | null | undefined>(initialPersonId?null:undefined);
  const [subjectTask,setSubjectTask]=useState<MonitorTask>();
  const [presentationDraft, setPresentationDraft] = useState<PresentationDraft>();
  const [presentationBusy, setPresentationBusy] = useState(false);
  const [presentationError, setPresentationError] = useState<'invalid' | 'conflict' | 'session' | 'generic'>();
  const presentationRequestId = useRef(0);
  const [draft, setDraft] = useState<Draft>(() => ({...empty(displays),subjectIds:initialPersonId?[initialPersonId]:[]}));
  const [error, setError] = useState<{ taskId?: string; value: unknown }>();
  const [formBusy, setFormBusy] = useState(false);
  const [taskBusy, setTaskBusy] = useState<Record<string, boolean>>({});
  const pending = useRef(new Set<string>());
  const formOwner = useRef<symbol | null>(null);
  const loadVersion = useRef(0);
  const [focus, setFocus] = useState<string|undefined>(initialTaskId?`monitor-card-${initialTaskId}`:initialPersonId?'monitor-instruction':undefined);
  const [announcement, setAnnouncement] = useState('');
  const [results, setResults] = useState<Record<string, { action: Action; value: MonitorRunResult }>>({});
  const [pollFailed, setPollFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const observedExecutions = useRef(new Map<string, string>());
  const [deleting, setDeleting] = useState<string>();
  useEffect(() => () => { presentationRequestId.current += 1; }, []);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    const response = await api<{ tasks: MonitorTask[] }>(base);
    if (version === loadVersion.current) { setTasks(response.tasks); setPollFailed(false); setError((current) => current?.value instanceof ApiError && current.value.code === 'OFFLINE' ? undefined : current); }
  }, [base]);
  const markBusy = (id: string, value: boolean) => {
    if (value) pending.current.add(id); else pending.current.delete(id);
    setTaskBusy((current) => ({ ...current, [id]: value }));
  };
  const upsert = (task: MonitorTask) => {
    ++loadVersion.current;
    setTasks((current) => current?.some((item) => item.id === task.id) ? current.map((item) => item.id === task.id ? task : item) : [task, ...(current ?? [])]);
  };
  const hasRunning = tasks?.some((task) => task.activeExecution || task.lifecycle.status === 'running');
  useEffect(() => {
    if (!hasRunning && !pollFailed) return;
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling) return;
      polling = true;
      setNow(Date.now());
      void load().catch(() => setPollFailed(true)).finally(() => { polling = false; });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasRunning, pollFailed, load]);
  useEffect(() => { void load().catch((value) => setError({ value })); }, [load]);
  useEffect(() => {
    for (const task of tasks ?? []) {
      const run = task.activeExecution ?? task.latestExecution;
      if (!run) continue;
      const previous = observedExecutions.current.get(run.id);
      observedExecutions.current.set(run.id, run.status);
      if (previous && previous !== run.status && ['succeeded', 'failed', 'superseded'].includes(run.status)) {
        setAnnouncement(t(run.status === 'succeeded' ? 'monitorActionDone' : run.status === 'failed' ? taskErrorKey(new ApiError(run.errorCode ?? '', 0, run.errorDetails ?? undefined)) : 'monitorErrorConflict'));
        // Completion must not move focus out of another task or a newly opened form.
        if (document.activeElement?.closest(`#monitor-card-${task.id}`)) setFocus(run.status === 'succeeded' ? run.kind === 'interpretation' ? `monitor-preview-${task.id}` : `monitor-result-${task.id}` : `monitor-card-${task.id}`);
      }
    }
  }, [tasks, t]);
  const acceptRun = (run: MonitorExecution) => {
    observedExecutions.current.set(run.id, run.status);
    setTasks((current) => current?.map((task) => task.id === run.taskId ? { ...task, activeExecution: ['queued', 'running'].includes(run.status) ? run : null, latestExecution: run } : task));
  };
  useEffect(() => {
    if (!focus || formBusy) return;
    const target = document.getElementById(focus);
    if (target) { target.focus(); setFocus(undefined); }
  }, [focus, formBusy, tasks, editing, error, results, deleting]);
  const beginEdit = (task: MonitorTask | null) => { setEditing(task); setDraft(task ? fromTask(task, displays) : empty(displays)); setError(undefined); setFocus('monitor-instruction'); };
  const fail = (value: unknown, taskId?: string) => { if (value instanceof ApiError && value.code === 'OFFLINE') setPollFailed(true); setError({ value, taskId }); setFocus(taskId ? `monitor-error-${taskId}` : 'monitor-error'); };
  const submit = async () => {
    if (formOwner.current || (editing && pending.current.has(editing.id))) return;
    const owner = Symbol('monitor-submit');
    formOwner.current = owner; setFormBusy(true); setError(undefined);
    // Interpretation outlives the form. Its cleanup must not unlock a later save.
    const releaseForm = () => {
      if (formOwner.current !== owner) return;
      formOwner.current = null; setFormBusy(false);
    };
    let saved: MonitorTask | undefined;
    const editingId = editing?.id;
    if (editingId) markBusy(editingId, true);
    try {
      const body = { instruction: draft.instruction, ...(draft.name.trim() ? { name: draft.name.trim() } : {}), ...(editing || draft.sourceUrl.trim() ? { sourceUrl: draft.sourceUrl.trim() } : {}), checkIntervalMinutes: draft.checkIntervalMinutes, noticeDaysBefore: draft.noticeDaysBefore, noticeLocalTime: draft.noticeLocalTime, targets: { personIds: draft.personIds, displayIds: draft.displayIds } };
      saved = editing ? await api<MonitorTask>(`${base}/${editing.id}`, 'PATCH', { ...body, expectedRevision: editing.revision }) : await api<MonitorTask>(base, 'POST', body);
      if(!editing&&draft.subjectIds.length){await api(`${base}/${saved.id}/subjects`,'PATCH',{expectedSubjectsRevision:saved.subjects.revision,personIds:draft.subjectIds});}
      upsert(saved); markBusy(saved.id, true);
      setResults((current) => { const next = { ...current }; delete next[saved!.id]; return next; });
      setEditing(undefined); releaseForm();
      setFocus(`monitor-card-${saved.id}`); setAnnouncement(t('monitorDraftSaved'));
      await load().catch(() => setPollFailed(true));
    } catch (value) { await load().catch(() => undefined); fail(value, saved?.id); }
    finally { if (saved) markBusy(saved.id, false); if (editingId) markBusy(editingId, false); releaseForm(); }
  };
  const action = async (task: MonitorTask, name: Action, quality?: 'standard' | 'smarter') => {
    if (pending.current.has(task.id) || !task.lifecycle.actions[name].enabled) return;
    markBusy(task.id, true); setError(undefined); setFocus(`monitor-card-${task.id}`); setAnnouncement(t('monitorWorking'));
    try {
      const result = await api<{ run?: MonitorExecution } & Partial<MonitorRunResult>>(`${base}/${task.id}/${name}`, 'POST', { expectedRevision: task.revision, ...(quality ? { quality } : {}) });
      if (name === 'interpret') setResults((current) => { const next = { ...current }; delete next[task.id]; return next; });
      if (result.run) { acceptRun(result.run); setFocus(`monitor-card-${task.id}`); }
      else if (name === 'test' || name === 'run' || name === 'smarter') {
        setResults((current) => ({ ...current, [task.id]: { action: name, value: result as MonitorRunResult } })); setFocus(`monitor-result-${task.id}`);
      } else { setFocus(name === 'interpret' ? `monitor-preview-${task.id}` : `monitor-card-${task.id}`); }
      await load().catch(() => setPollFailed(true)); if (!result.run || result.run.status === 'succeeded') setAnnouncement(t('monitorActionDone'));
    } catch (value) { await load().catch(() => undefined); fail(value, value instanceof ApiError && value.code === 'NOT_FOUND' ? undefined : task.id); }
    finally { markBusy(task.id, false); }
  };
  const remove = async (task: MonitorTask) => {
    if (pending.current.has(task.id) || !task.lifecycle.actions.delete.enabled) return;
    markBusy(task.id, true); setError(undefined); setFocus(`monitor-card-${task.id}`);
    try {
      await api(`${base}/${task.id}`, 'DELETE', { expectedRevision: task.revision });
      ++loadVersion.current; setTasks((current) => current?.filter((item) => item.id !== task.id));
      setDeleting(undefined); setFocus('monitor-title'); setAnnouncement(t('monitorDeleted'));
    } catch (value) {
      await load().catch(() => undefined);
      const missing = value instanceof ApiError && value.code === 'NOT_FOUND';
      if (missing) setDeleting(undefined);
      fail(value, missing ? undefined : task.id);
    } finally { markBusy(task.id, false); }
  };
  const toggle = (key: 'personIds' | 'displayIds', id: string) => setDraft((value) => ({ ...value, [key]: value[key].includes(id) ? value[key].filter((item) => item !== id) : [...value[key], id] }));
  const openPresentation = (task: MonitorTask) => {
    if (presentationBusy) return;
    presentationRequestId.current += 1;
    const presentation = task.presentation;
    setPresentationDraft({ taskId: task.id, kind: presentation?.kind ?? null, schoolEndLocalTime: presentation?.schoolEndLocalTime ?? '13:00', revision: presentation?.revision ?? 1, conflict: false });
    setPresentationError(undefined);
  };
  const reloadPresentation = async () => {
    if (!presentationDraft || presentationBusy) return;
    const requestId = ++presentationRequestId.current;
    setPresentationBusy(true); setPresentationError(undefined);
    try {
      const current = await api<{ taskId: string; presentationKind: PresentationKind; schoolEndLocalTime: string | null; presentationRevision: number }>(presentationPath(householdId, presentationDraft.taskId));
      if (requestId !== presentationRequestId.current) return;
      setPresentationDraft({ taskId: current.taskId, kind: current.presentationKind, schoolEndLocalTime: current.schoolEndLocalTime ?? '13:00', revision: current.presentationRevision, conflict: false });
      setTasks((items) => items?.map((task) => task.id === current.taskId ? { ...task, presentation: { kind: current.presentationKind, schoolEndLocalTime: current.schoolEndLocalTime, revision: current.presentationRevision } } : task));
    } catch (value) {
      if (requestId === presentationRequestId.current) {
        const denied = value instanceof ApiError && (value.status === 401 || value.status === 403 || ['FORBIDDEN', 'UNAUTHORIZED', 'UNAUTHENTICATED'].includes(value.code));
        setPresentationDraft((current) => current ? { ...current, conflict: true } : current);
        setPresentationError(denied ? 'session' : 'generic');
      }
    } finally { if (requestId === presentationRequestId.current) setPresentationBusy(false); }
  };
  const savePresentation = async () => {
    if (!presentationDraft || presentationBusy) return;
    let body: ReturnType<typeof monitorPresentationUpdateBody>;
    try { body = monitorPresentationUpdateBody(presentationDraft.kind, presentationDraft.schoolEndLocalTime, presentationDraft.revision); }
    catch { setPresentationError('invalid'); return; }
    const requestId = ++presentationRequestId.current;
    setPresentationBusy(true); setPresentationError(undefined);
    try {
      const saved = await api<{ taskId: string; presentationKind: PresentationKind; schoolEndLocalTime: string | null; presentationRevision: number }>(presentationPath(householdId, presentationDraft.taskId), 'PUT', body);
      if (requestId !== presentationRequestId.current) return;
      setTasks((items) => items?.map((task) => task.id === saved.taskId ? { ...task, presentation: { kind: saved.presentationKind, schoolEndLocalTime: saved.schoolEndLocalTime, revision: saved.presentationRevision } } : task));
      setPresentationDraft(undefined); setAnnouncement(t('monitorPresentationSaved'));
    } catch (value) {
      if (requestId !== presentationRequestId.current) return;
      if (value instanceof ApiError && (value.status === 409 || value.code === 'REVISION_CONFLICT')) {
        await load().catch(() => undefined);
        if (requestId !== presentationRequestId.current) return;
        setPresentationDraft((current) => current ? { ...current, conflict: true } : current);
        setPresentationError('conflict');
      } else if (value instanceof ApiError && (value.status === 401 || value.status === 403 || ['FORBIDDEN', 'UNAUTHORIZED', 'UNAUTHENTICATED'].includes(value.code))) {
        setPresentationDraft((current) => current ? { ...current, conflict: true } : current);
        setPresentationError('session');
      }
      else setPresentationError('generic');
    } finally { if (requestId === presentationRequestId.current) setPresentationBusy(false); }
  };
  const names = (task: MonitorTask) => [...people.filter((p) => task.targets.personIds.includes(p.id)).map((p) => p.display_name), ...displays.filter((d) => task.targets.displayIds.includes(d.id)).map((d) => d.name)].join(', ') || t('monitorRuleNone');
  const list = (values: string[]) => values.join(', ') || t('monitorRuleNone');
  const errorNotice = (taskId?: string) => {
    const task = taskId ? tasks?.find((item) => item.id === taskId) : undefined;
    const storedError = !task?.activeExecution && task?.latestExecution?.errorCode ? new ApiError(task.latestExecution.errorCode, 0, task.latestExecution.errorDetails ?? undefined) : undefined;
    const value = error && error.taskId === taskId ? error.value : storedError;
    if (!value) return null;
    const candidates = locationCandidates(value);
    const validationIssues = value instanceof ApiError ? monitorValidationIssues(value.details) : [];
    return <div className="notice error monitor-error" id={taskId ? `monitor-error-${taskId}` : 'monitor-error'} tabIndex={-1} role="alert">
      <p>{t(taskErrorKey(value))}</p>
      {storedError && task?.lastCheckedAt && <small>{t('monitorFailureLastChecked', { time: formatDate(task.lastCheckedAt, locale, timezone) })}</small>}
      {validationIssues.length > 0 && <ul className="monitor-validation-issues">{validationIssues.map(({ field, issue }, index) => <li key={`${field}:${issue}:${index}`}>{t('monitorValidationIssue', { field: t(field), issue: t(issue) })}</li>)}</ul>}
      {candidates.length > 0 && <ul className="monitor-location-options">{candidates.map((place) => <li key={place}>
        {task && task.lifecycle.actions.edit.enabled && task.instruction.length + t('monitorLocationClarification', { place }).length < 2000 ? <button type="button" disabled={formBusy || Boolean(taskBusy[task.id])} onClick={() => {
          beginEdit(task);
          setDraft({ ...fromTask(task, displays), instruction: `${t('monitorLocationClarification', { place })}\n${task.instruction}` });
        }}>{t('monitorChooseLocation', { place })}</button> : place}
      </li>)}</ul>}
    </div>;
  };
  const sourceName = (source: MonitorSource) => isWeatherSource(source) ? t('monitorWeatherSource') : source.label || source.sourceUrl;
  const sourceDetails = (source: MonitorSource, includeFetched = true) => <>
    {source.canonicalLocation && <p>{t('monitorLocation')}: {source.canonicalLocation}</p>}
    {includeFetched && <small>{t('monitorSourceChecked')} <time dateTime={source.fetchedAt}>{formatDate(source.fetchedAt, locale, timezone)}</time></small>}
    {source.forecastUpdatedAt && <small>{t('monitorForecastUpdated')} <time dateTime={source.forecastUpdatedAt}>{formatDate(source.forecastUpdatedAt, locale, timezone)}</time></small>}
    {source.validFrom && <small>{t('monitorForecastValid')} <time dateTime={source.validFrom}>{formatDate(source.validFrom, locale, timezone)}</time>{source.validTo && <> – <time dateTime={source.validTo}>{formatDate(source.validTo, locale, timezone)}</time></>}</small>}
  </>;
  const findings = (events: MonitorTask['events']) => events.length ? events.map((event, index) => <div className="monitor-finding" key={`${event.date}:${index}`}><strong>{event.date}{event.time ? ` ${event.time.slice(0, 5)}` : ''} · {event.description}</strong>{event.actions.length > 0 && <p>{event.actions.join(' · ')}</p>}{event.who.length > 0 && <p>{event.who.join(', ')}</p>}<details><summary>{t('monitorSourceEvidence')}</summary><blockquote>{event.evidence.quote}</blockquote><a href={event.evidence.sourceUrl} target="_blank" rel="noreferrer">{t('monitorOpenSource')}</a>{event.evidence.sources?.map((source, sourceIndex)=><div className="monitor-supporting-evidence" key={`${source.sourceUrl}:${sourceIndex}`}><small>{t('monitorSupportingEvidence')}</small><blockquote>{source.quote}</blockquote><a href={source.sourceUrl} target="_blank" rel="noreferrer">{t('monitorOpenSource')}</a></div>)}{event.uncertainty && <p>{t('monitorUncertainty')}: {event.uncertainty}</p>}</details></div>) : <p>{t('monitorNoEvents')}</p>;
  if (!tasks) return <section className="monitor-page">{errorNotice()}{error ? <button className="button" onClick={() => void load().then(() => setError(undefined)).catch((value) => fail(value))}>{t('retry')}</button> : <Loading />}</section>;
  return <section className="monitor-page" aria-labelledby="monitor-title">
    <header className="section-heading"><div><p className="eyebrow">{t('monitorEyebrow')}</p><h1 id="monitor-title" tabIndex={-1}>{t('monitors')}</h1><p>{t('monitorBody')}</p></div><button className="button primary" disabled={formBusy} onClick={() => beginEdit(null)}><Icon name="plus" />{t('monitorNew')}</button></header>
    <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    {errorNotice()}
    {pollFailed && <p className="notice" role="status">{t('monitorConnectionLost')}</p>}
    {editing !== undefined && <form className="surface-card form-stack monitor-form" aria-busy={formBusy} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <h2>{editing ? t('monitorEdit') : t('monitorQuestion')}</h2>
      {editing && <p>{t('monitorEditHint')}</p>}
      <fieldset disabled={formBusy} className="form-stack">
        <div className="field"><label htmlFor="monitor-instruction">{t('monitorInstruction')}</label><textarea id="monitor-instruction" aria-describedby="monitor-instruction-hint" required minLength={10} maxLength={2000} rows={4} value={draft.instruction} onChange={(e) => setDraft({ ...draft, instruction: e.target.value })} /><small id="monitor-instruction-hint">{t('monitorInstructionHint')}</small></div>
        <details open={Boolean(editing)} className="monitor-options"><summary>{t('monitorOptionalDetails')}</summary><div className="form-stack">
          <Field label={t('monitorSource')} hint={t('monitorSourceHint')}><input type="url" maxLength={2048} value={draft.sourceUrl} onChange={(e) => setDraft({ ...draft, sourceUrl: e.target.value })} /></Field>
          <Field label={t('monitorName')}><input maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <div className="form-grid"><Field label={t('monitorFrequency')}><select value={draft.checkIntervalMinutes} onChange={(e) => setDraft({ ...draft, checkIntervalMinutes: Number(e.target.value) })}>{![60, 360, 1440, 10080].includes(draft.checkIntervalMinutes) && <option value={draft.checkIntervalMinutes}>{t('monitorRuleScheduleValue', { minutes: draft.checkIntervalMinutes })}</option>}<option value={60}>{t('monitorHourly')}</option><option value={360}>{t('monitorSixHours')}</option><option value={1440}>{t('monitorDaily')}</option><option value={10080}>{t('monitorWeekly')}</option></select></Field><Field label={t('monitorDaysBefore')}><input type="number" min={0} max={30} required value={draft.noticeDaysBefore} onChange={(e) => setDraft({ ...draft, noticeDaysBefore: Number(e.target.value) })} /></Field><Field label={t('monitorNotice')}><input type="time" required value={draft.noticeLocalTime} onChange={(e) => setDraft({ ...draft, noticeLocalTime: e.target.value })} /></Field></div>
        </div></details>
        {!editing&&<fieldset><legend>{t('subjectsTitle')}</legend><p className="field-hint">{t('subjectsSeparateHint')}</p><label className="check"><input type="checkbox" checked={!draft.subjectIds.length} onChange={e=>{if(e.target.checked)setDraft({...draft,subjectIds:[]})}}/>{t('subjectsHousehold')}</label>{people.map(person=><label className="check" key={person.id}><input type="checkbox" checked={draft.subjectIds.includes(person.id)} onChange={e=>setDraft({...draft,subjectIds:e.target.checked?[...draft.subjectIds,person.id]:draft.subjectIds.filter(id=>id!==person.id)})}/>{person.display_name}</label>)}</fieldset>}
        <fieldset><legend>{t('monitorRecipients')}</legend><div className="monitor-targets">{people.map((p) => <label key={p.id}><input type="checkbox" checked={draft.personIds.includes(p.id)} onChange={() => toggle('personIds', p.id)} />{p.display_name}</label>)}{selectableDisplays(displays).map((d) => <label key={d.id}><input type="checkbox" checked={draft.displayIds.includes(d.id)} onChange={() => toggle('displayIds', d.id)} />{d.name}</label>)}</div><p className="field-hint">{t('monitorRecipientsHint')}</p></fieldset>
        <div className="card-actions"><button className="button primary" disabled={!draft.personIds.length && !draft.displayIds.length}>{formBusy ? t('monitorWorking') : t('monitorSaveDraft')}</button><button type="button" className="button" onClick={() => { setEditing(undefined); setFocus('monitor-title'); }}>{t('cancel')}</button></div>
      </fieldset>
    </form>}
    {subjectTask&&<SubjectEditor task={subjectTask} people={people} householdId={householdId} onClose={()=>setSubjectTask(undefined)} onSaved={load}/>}
    <div className="monitor-grid">{tasks.map((task) => {
      const completedRun = task.latestExecution;
      const completedSummary = completedRun?.resultSummary;
      const summaryCanRender = completedSummary?.outcome === 'unchanged' || Boolean(completedSummary?.resultKind && completedSummary.result);
      const persistedPreview = completedRun?.status === 'succeeded' && completedRun.kind !== 'interpretation' && completedSummary?.outcome && summaryCanRender ? { action: completedRun.kind === 'manual' ? 'run' as const : completedRun.kind === 'scheduled' ? 'saved' as const : completedRun.kind, value: completedSummary } : undefined;
      const preview = persistedPreview ?? results[task.id] ?? (task.state !== 'draft' && task.latestResult ? { action: 'saved' as const, value: { ...task.latestResult, outcome: 'changed' as const } } : undefined);
      const visibleResult = preview?.value.outcome === 'unchanged' ? (task.state !== 'draft' ? task.latestResult : null) : preview?.value;
      const resultNotice = monitorResultNotice(completedRun, Boolean(task.latestResult || task.events.length || task.lastResult));
      const resultNoticeKey = monitorResultNoticeKey(resultNotice);
      const lifecycle = task.lifecycle;
      const execution = task.activeExecution;
      const working = Boolean(taskBusy[task.id]) || Boolean(execution) || lifecycle.status === 'running';
      const stillWorking = execution?.startedAt && now - Date.parse(execution.startedAt) >= 60_000;
      const stageKey: TranslationKey = execution ? ({ queued: 'monitorQueued', preparing: 'monitorStagePreparing', fetching_source: 'monitorStageSource', fetching_weather: 'monitorStageWeather', analyzing: 'monitorStageAnalyzing', validating: 'monitorStageValidating', finalizing: 'monitorStageFinalizing' } as const)[execution.progress.stage] : 'monitorStagePreparing';
      const can = (name: keyof typeof lifecycle.actions) => !working && lifecycle.actions[name].enabled;
      const rule = lifecycle.setupComplete ? task.interpretedRule : null;
      const statusKey: TranslationKey = working ? execution?.status === 'queued' ? 'monitorQueued' : stillWorking ? 'monitorStillWorking' : 'monitorStateRunning' : lifecycle.status === 'setup_failed' && ['MONITOR_LOCATION_REQUIRED', 'MONITOR_LOCATION_AMBIGUOUS', 'MONITOR_LOCATION_NOT_FOUND'].includes(task.errorCode ?? '') ? 'monitorStateLocationNeeded' : ({ incomplete: 'monitorStateIncomplete', setup_failed: 'monitorStateSetupFailed', ready_for_approval: 'monitorStateDraft', active: 'monitorStateActive', paused: 'monitorStatePaused', running: 'monitorStateRunning' } as const)[lifecycle.status];
      const blockedReason = (reason: string | null): TranslationKey => reason === 'permission_denied' ? 'monitorErrorPermission' : reason === 'targets_invalid' ? task.lastCheckedAt ? 'monitorErrorTargetsChecked' : 'monitorErrorTargets' : reason === 'running' ? 'monitorErrorRunning' : 'monitorErrorSetupRequired';
      const resultSourceUrl = visibleResult?.result?.evidence?.sourceUrl ?? visibleResult?.sourceUrl ?? preview?.value.sourceUrl;
      const resultSources = [...new Map((visibleResult?.sources ?? []).map((source) => [source.sourceUrl, source])).values()];
      const resultSource = resultSources.find((source) => source.sourceUrl === resultSourceUrl);
      const weatherTask = task.sourceKinds?.includes('weather') ?? (!task.sourceUrl || Boolean(rule?.location));
      const observedAt = resultSources.find((source) => source.sourceUrl === resultSourceUrl)?.fetchedAt ?? visibleResult?.checkedAt ?? preview?.value.checkedAt;
      const durableWorking=Boolean(execution || lifecycle.status === 'running');
      return <article className="surface-card monitor-card" key={task.id} id={`monitor-card-${task.id}`} tabIndex={-1} aria-labelledby={`monitor-name-${task.id}`}>
        <div className="card-top"><h2 id={`monitor-name-${task.id}`}>{task.name}</h2><span className={`monitor-state ${task.state}`}>{t(statusKey)}</span></div>
        <p>{task.instruction}</p><div className="monitor-subjects"><p>{t("subjectsTitle")}: {people.filter(person=>task.subjects.personIds.includes(person.id)).map(person=>person.display_name).join(" · ")||t("subjectsHousehold")}</p><button className="button" onClick={()=>setSubjectTask(task)}>{t("subjectsEdit")}</button></div>
        <div className="monitor-presentation-row"><p>{t('monitorPresentationLabel')}: {task.presentation.kind === 'school' ? t('monitorPresentationSchoolUntil', { time: task.presentation.schoolEndLocalTime ?? '13:00' }) : t('monitorPresentationOff')}</p><button className="button" type="button" disabled={presentationBusy} onClick={() => openPresentation(task)}>{t('monitorPresentationEdit')}</button></div>
        {presentationDraft?.taskId === task.id && <form className="monitor-presentation-editor" onSubmit={(event) => { event.preventDefault(); void savePresentation(); }} aria-busy={presentationBusy}>
          <h3>{t('monitorPresentationTitle')}</h3><p className="field-hint">{t('monitorPresentationHint')}</p>
          <label className="check"><input type="checkbox" checked={presentationDraft.kind === 'school'} disabled={presentationBusy} onChange={(event) => { setPresentationDraft((current) => current ? { ...current, kind: event.target.checked ? 'school' : null } : current); if (!presentationDraft.conflict) setPresentationError(undefined); }} />{t('monitorPresentationEnable')}</label>
          {presentationDraft.kind === 'school' && <div className="field"><label htmlFor={`monitor-school-time-${task.id}`}>{t('monitorPresentationEndTime')}</label><input id={`monitor-school-time-${task.id}`} type="time" required value={presentationDraft.schoolEndLocalTime} disabled={presentationBusy} onChange={(event) => { setPresentationDraft((current) => current ? { ...current, schoolEndLocalTime: event.target.value } : current); if (!presentationDraft.conflict) setPresentationError(undefined); }} /></div>}
          <p className="field-hint">{t('monitorPresentationExpiryHint')}</p>
          {presentationError && <div className="notice error" role="alert"><p>{t(presentationError === 'invalid' ? 'monitorPresentationInvalidTime' : presentationError === 'conflict' ? 'monitorPresentationConflict' : presentationError === 'session' ? 'monitorPresentationSession' : 'monitorPresentationError')}</p>{(presentationError === 'conflict' || presentationError === 'session') && <button type="button" disabled={presentationBusy} onClick={() => void reloadPresentation()}>{t('monitorPresentationReload')}</button>}</div>}
          <div className="card-actions"><button className="button primary" disabled={presentationBusy || presentationDraft.conflict}>{presentationBusy ? t('monitorWorking') : t('save')}</button><button className="button" type="button" disabled={presentationBusy} onClick={() => { presentationRequestId.current += 1; setPresentationDraft(undefined); setPresentationError(undefined); }}>{t('cancel')}</button></div>
        </form>}
        {task.usesSmarterAi && <p className="monitor-quality-preference">{t('monitorUsesSmarterAi')}</p>}
        <div className="monitor-source-list">
          {task.sourceUrl && <a className="monitor-source" href={task.sourceUrl} target="_blank" rel="noreferrer">{weatherTask ? `${t('monitorWebSource')}: ${new URL(task.sourceUrl).hostname}` : task.sourceUrl}</a>}
          {weatherTask && <a className="monitor-source" href="https://www.met.no/" target="_blank" rel="noreferrer">{t('monitorWeatherSource')}</a>}
        </div>
        {rule && <div className="preview-panel" id={`monitor-preview-${task.id}`} tabIndex={-1} aria-labelledby={`monitor-preview-title-${task.id}`}>
          <p className="eyebrow" id={`monitor-preview-title-${task.id}`}>{t('monitorInterpretation')}</p><strong>{rule.summary}</strong>
          <dl className="monitor-rule">
            {rule.location?.canonicalName && <div><dt>{t('monitorLocation')}</dt><dd>{placeLabel(rule.location)}<small><a href="https://www.kartverket.no/" target="_blank" rel="noreferrer">{t('monitorLocationCredit')}</a></small></dd></div>}
            <div><dt>{t('monitorResultType')}</dt><dd>{t(rule.resultKind === 'answer' ? 'monitorAnswer' : 'monitorEvents')}</dd></div>
            {rule.resultKind !== 'answer' && !rule.weatherCondition && <div><dt>{t('monitorRuleEventTypes')}</dt><dd>{list(rule.eventTypes)}</dd></div>}
            <div><dt>{t('monitorRuleSchedule')}</dt><dd>{rule.schedule ? t('monitorDailyScheduleValue', { time: rule.schedule.localTime, timezone: rule.schedule.timezone }) : t('monitorRuleScheduleValue', { minutes: task.checkIntervalMinutes })}</dd></div>
            {rule.forecastPeriod && <div><dt>{t('monitorForecastPeriod')}</dt><dd>{t(({ today: 'monitorPeriodToday', tomorrow: 'monitorPeriodTomorrow', date: 'monitorPeriodDate' } as const)[rule.forecastPeriod.period], { date: rule.forecastPeriod.date ?? '—' })} · {t(({ all: 'monitorWindowAll', night: 'monitorWindowNight', morning: 'monitorWindowMorning', afternoon: 'monitorWindowAfternoon', evening: 'monitorWindowEvening' } as const)[rule.forecastPeriod.timeWindow])}</dd></div>}
            {rule.weatherCondition && <div className="monitor-condition"><dt>{t('monitorWeatherCondition')}</dt><dd>
              {rule.weatherCondition.conditions.map((condition, index) => <div key={condition.kind}>{index > 0 && <strong className="monitor-condition-or">{t('monitorConditionOr')}</strong>}<span>{condition.kind === 'rain' ? t('monitorWeatherRainCondition') : t('monitorWeatherWindCondition', { threshold: condition.thresholdMps })}</span>{condition.kind === 'max_wind_speed' && <small>{t('monitorWeatherWindHint', { threshold: condition.thresholdMps })}</small>}</div>)}
              <p>{t('monitorWeatherNoAlert')}</p>
            </dd></div>}
            {rule.resultKind !== 'answer' && <div><dt>{t('monitorRuleNotice')}</dt><dd>{rule.schedule && rule.weatherCondition ? t('monitorDailyWeatherNotice') : t('monitorRuleNoticeValue', { days: task.noticeDaysBefore, time: task.noticeLocalTime, timezone })}</dd></div>}
            <div><dt>{t('monitorRuleTargets')}</dt><dd>{names(task)}</dd></div>
          </dl>{task.state === 'draft' && <p>{t('monitorApprovalHint')}</p>}
        </div>}
        {resultNoticeKey && <p className="notice" role="status">{t(resultNoticeKey)}</p>}
        {preview && <section className="monitor-result" id={`monitor-result-${task.id}`} tabIndex={-1} aria-labelledby={`monitor-result-title-${task.id}`}><h3 id={`monitor-result-title-${task.id}`}>{t(preview.action === 'smarter' ? 'monitorSmarterResult' : preview.action === 'test' ? 'monitorTestResult' : 'monitorLastResult')}</h3><>{preview.action !== 'saved' && <p className="field-hint">{t(preview.action === 'run' ? 'monitorRunPreservesSchedule' : 'monitorPreviewHint')}</p>}</>{preview.value.outcome === 'unchanged' && <p>{t('monitorResultUnchanged')}</p>}{visibleResult?.resultKind === 'answer' ? (visibleResult.result?.status === 'none' ? <p>{t('monitorNoFindingsSuccess')}</p> : <><p className="monitor-answer">{visibleResult.result?.answer}</p>{(visibleResult.result?.evidence && shouldShowAnswerEvidence(resultSources) || visibleResult.result?.uncertainty) && <details><summary>{t('monitorSourceEvidence')}</summary>{visibleResult.result?.evidence && shouldShowAnswerEvidence(resultSources) && <blockquote>{visibleResult.result.evidence.quote}</blockquote>}{visibleResult.result?.uncertainty && <p>{t('monitorUncertainty')}: {visibleResult.result.uncertainty}</p>}</details>}</>) : visibleResult?.resultKind === 'events' ? (resultNotice === 'success_no_findings' ? null : findings(visibleResult.result?.events ?? [])) : null}{resultSourceUrl && <a className="monitor-result-source" href={resultSourceUrl} target="_blank" rel="noreferrer">{resultSource && isWeatherSource(resultSource) ? t('monitorWeatherSource') : t('monitorOpenSource')}</a>}{observedAt && <small className="monitor-observed-at">{t('monitorSourceChecked')} <time dateTime={observedAt}>{formatDate(observedAt, locale, timezone)}</time></small>}{resultSource && resultSources.length === 1 && isWeatherSource(resultSource) && <div className="monitor-forecast-details">{sourceDetails(resultSource, false)}</div>}{resultSources.length > 1 && <details className="monitor-sources"><summary>{t('monitorSourcesUsed')}</summary><ul>{resultSources.map((source) => <li key={source.sourceUrl}><a href={source.sourceUrl} target="_blank" rel="noreferrer">{sourceName(source)}</a>{sourceDetails(source)}</li>)}</ul></details>}{preview.action === 'smarter' && task.state !== 'draft' && <><p>{t('monitorSmarterChoice')}</p><div className="card-actions"><button disabled={!can('quality')} onClick={() => void action(task, 'quality', 'smarter')}>{t('monitorKeepSmarter')}</button><button disabled={!can('quality')} onClick={() => void action(task, 'quality', 'standard')}>{t('monitorKeepStandard')}</button></div></>}</section>}
        {!preview && task.state !== 'draft' && task.events.length > 0 && <details className="monitor-findings"><summary>{t('monitorFindings', { count: task.events.length })}</summary>{findings(task.events)}</details>}
        {!preview && task.state !== 'draft' && task.lastResult && !/^(\d+) event\(s\)$|^unchanged$|^failed$/.test(task.lastResult) && <section className="monitor-result"><h3>{t('monitorLastResult')}</h3><p className="monitor-answer">{task.lastResult}</p>{(task.source?.finalUrl || task.sourceUrl) && <a href={task.source?.finalUrl || task.sourceUrl!} target="_blank" rel="noreferrer">{weatherTask ? t('monitorWeatherSource') : t('monitorOpenSource')}</a>}</section>}
        <dl className="monitor-meta"><div><dt>{t('monitorNext')}</dt><dd>{task.nextCheckAt ? formatDate(task.nextCheckAt, locale, timezone) : '—'}</dd></div><div><dt>{t('monitorLastCheck')}</dt><dd>{task.lastCheckedAt ? formatDate(task.lastCheckedAt, locale, timezone) : '—'}</dd></div></dl>
        <p className="monitor-stats">{t('monitorStats', { checks: task.stats.checks, ai: task.stats.aiCalls })}</p>
        {errorNotice(task.id)}{!working && !task.latestExecution?.errorCode && task.errorCode && error?.taskId !== task.id && <p className="notice error" role="alert">{t(taskErrorKey(task.errorCode))}</p>}
        {working && <div className="notice monitor-progress" id={`monitor-working-${task.id}`} role="status"><p className="monitor-progress-stage"><span className="spinner monitor-progress-spinner" aria-hidden="true" /><strong>{t(durableWorking ? stageKey : 'monitorStarting')}</strong></p>{durableWorking && execution?.usesLocalAi && <p>{t('monitorLocalWork')}</p>}{durableWorking && execution && <p>{t('monitorExpectedDuration', { minimum: Math.max(1, Math.ceil(execution.expectedDurationSeconds / 150)), minutes: Math.max(1, Math.ceil(execution.expectedDurationSeconds / 60)) })}</p>}{execution?.id && <p>{t('monitorLeavePage')}</p>}</div>}
        {!working && lifecycle.status === 'incomplete' && <p className="field-hint">{lifecycle.actions.test.reason === 'targets_invalid' ? t(blockedReason('targets_invalid'), task.lastCheckedAt ? { time: formatDate(task.lastCheckedAt, locale, timezone) } : undefined) : t('monitorIncompleteHint')}</p>}
        {!working && lifecycle.status === 'setup_failed' && <p className="field-hint">{t('monitorSetupFailedHint')}</p>}
        {!working && lifecycle.status === 'ready_for_approval' && !can('approve') && <p className="notice" id={`monitor-approve-reason-${task.id}`}>{t(blockedReason(lifecycle.actions.approve.reason))}</p>}
        <div className="card-actions monitor-actions" aria-busy={working}>
          {working ? <button onClick={() => void load().catch(() => setPollFailed(true))}>{t('monitorRefresh')}</button> : <>
            {can('interpret') && !lifecycle.setupComplete && <button onClick={() => void action(task, 'interpret')}>{t(lifecycle.status === 'setup_failed' ? 'monitorRetrySetup' : 'monitorCreateSetup')}</button>}
            {can('run') && <button className="button primary" onClick={() => void action(task, 'run')}>{t('monitorRunNow')}</button>}
            {can('test') && <button className="button primary" onClick={() => void action(task, 'test')}>{t('monitorTestNow')}</button>}
            {lifecycle.status === 'ready_for_approval' && <button disabled={!can('approve')} aria-describedby={!can('approve') ? `monitor-approve-reason-${task.id}` : undefined} onClick={() => void action(task, 'approve')}>{t('monitorApprove')}</button>}
            {can('smarter') && <button onClick={() => void action(task, 'smarter')}>{t('monitorTrySmarter')}</button>}
            {can('edit') && <button disabled={formBusy} onClick={() => beginEdit(task)}>{t('edit')}</button>}
            {can('pause') && <button onClick={() => void action(task, 'pause')}>{t('monitorPause')}</button>}
            {can('resume') && <button onClick={() => void action(task, 'resume')}>{t('monitorResume')}</button>}
            {can('delete') && <button onClick={() => { setDeleting(task.id); setFocus(`monitor-delete-${task.id}`); }}>{t('delete')}</button>}
          </>}
        </div>
        {deleting === task.id && !working && <div className="notice monitor-delete" id={`monitor-delete-${task.id}`} tabIndex={-1}><p>{t('monitorDeleteConfirm')}</p><div className="card-actions"><button disabled={!can('delete')} onClick={() => void remove(task)}>{t('monitorDeleteYes')}</button><button onClick={() => { setDeleting(undefined); setFocus(`monitor-card-${task.id}`); }}>{t('cancel')}</button></div></div>}

      </article>;
    })}</div>
    {!tasks.length && editing === undefined && <p className="surface-card">{t('monitorEmpty')}</p>}
  </section>;
}
