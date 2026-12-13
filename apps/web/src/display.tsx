import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { DisplayPlanCard } from "./plan-presentation";
import { FamilyHub } from "./family-hub";
import { HouseholdActivityWeek, SchoolActivityCard } from "./home-activities";
import { HouseholdBoardCards } from "./household-boards";
import { dateOffset, displayHouseholdBoardAdapter, type HouseholdBoardAdapter } from "./household-board-adapters";
import { calendarActivityEnded, mergeTimelineEntries, timelineActivityVisible, timelineDayHistoryVisible } from "./home-activity-presentation";
import type { HouseholdTimelineActivity, HubPerson } from "./home-types";
import { DisplayMediaPlayback } from "./media-library";
import { displayMediaAdapter, type DisplayMediaProjection } from "./media-adapters";
import { DeviceHomeAssistantControls } from "./home-assistant-controls";
import { secureUuid } from "./secure-uuid";
import { sha256 } from "@noble/hashes/sha2.js";
import { api, ApiError } from "./api";
import type { Card, Projection } from "./types";
import { calendarEmptyMessage, calendarReadinessMessage, displayChromePlan, displayFamilyCardPlan, displayFamilyContentVisible, displayReadinessCard, displaySecondaryCalendarItems, displaySecondaryCardVisible, familyLayoutBirthdayEntries, visibleDisplayBirthdays, type CalendarReadiness } from "./display-admin-presentation";
import {
  Avatar,
  Brand,
  Check,
  Dialog,
  Empty,
  ErrorNotice,
  Icon,
  LocaleProvider,
  PrefControls,
  useAction,
  useI18n,
  usePreferences,
  type Preferences,
} from "./ui";
import { formatCalendarEventRange, formatDate, wallInput } from "./time";
import { advanceHomeBirthdays } from "./home-presentation";
import { currentDisplayActivity, displayActivityAfterFailure, displayActivityVisible, displayMessageAudienceAllowed, permittedDisplayMessageAudience, pendingDisplayMessage, snapshotDisplayActivity, type DisplayActivityScope, type DisplayActivitySnapshot, type PendingDisplayMessage, type DisplayMessageRecipients } from "./display-lifecycle";
import {
  disconnected,
  streamSignal,
  projectionRecovered,
  type StreamSignal,
} from "./stream-health";
import {
  currentCards,
  currentHub,
  restoreCache,
  serverTime,
  type CacheClock,
  type CachedProjection,
} from "./display-cache";
import { isCurrentDisplaySource, isCurrentDisplayCallback, displayCredentialLossKnown, canCompleteDisplayPairing, isDisplayCacheForCurrentSource, sameDisplaySourceEvent, readDisplaySourceEvent, subscribeDisplaySourceEvents, type DisplaySourceEvent } from "./display-source-session";
import { displaySourceCoordinator, DISPLAY_CACHE_KEY } from "./display-source-coordinator";
const CACHE = DISPLAY_CACHE_KEY;
type RuntimeSourceToken={displayId:string|null;epoch:number;generation:number;canonical:DisplaySourceEvent|null};
function readCache(): {
  projection: Projection;
  clock: CacheClock;
  lastUpdated: string;
  cacheValue:string;
  sourceEvent:DisplaySourceEvent;
} | null {
  try {
    const raw = localStorage.getItem(CACHE);
    if (!raw) return null;
    const value = JSON.parse(raw) as CachedProjection;
    const source = displaySourceCoordinator.read();
    if (!Number.isSafeInteger(value.sourceEpoch) || !isDisplayCacheForCurrentSource({displayId:value.projection.display.id,epoch:value.sourceEpoch as number},source) || !sameDisplaySourceEvent(source,displaySourceCoordinator.read())) {
      return null;
    }
    const clock = restoreCache(value, Date.now(), performance.now());
    if (!clock) {
      return null;
    }
    return {
      projection: value.projection,
      clock,
      lastUpdated: value.lastUpdated,
      cacheValue:raw,sourceEvent:source!,
    };
  } catch {
    return null;
  }
}
export function DisplayApp() {
  const [prefs, setPrefs] = usePreferences("samvev.display.preferences");
  return (
    <LocaleProvider locale={prefs.locale}>
      <DisplayRuntime prefs={prefs} setPrefs={setPrefs} />
    </LocaleProvider>
  );
}

/** Draws only the display-scoped media projection's selected, readable background. */
export function DisplayWallBackground({ media, theme, privacyMode = false }: { media?: DisplayMediaProjection | null; theme: "light" | "dark" | "system"; privacyMode?: boolean }) {
  const background = media?.background ?? media?.householdBackground ?? null;
  if (privacyMode || !background) return null;
  return <div className="display-wall-background" data-theme={theme} data-review-private="wall-background" aria-hidden="true"><img src={background.previewUrl} alt="" referrerPolicy="no-referrer"/></div>;
}

export function displayWallBackgroundGeneration(projection: Pick<Projection, "display" | "setup" | "generatedAt">, sourceEpoch: number): string {
  return JSON.stringify([sourceEpoch, projection.display.id, projection.display.privacyMode, projection.display.setupId ?? null, projection.setup?.id ?? null, projection.setup?.backgroundId ?? null, projection.generatedAt]);
}

export function displayWallBackgroundAfterRefresh(result: { media: DisplayMediaProjection | null } | { error: unknown }): DisplayMediaProjection | null {
  return "error" in result ? null : result.media;
}

function DisplayWallBackgroundLayer({ displayId, generation, theme, privacyMode }: { displayId: string; generation: string; theme: "light" | "dark" | "system"; privacyMode: boolean }) {
  const adapter = useMemo(() => displayMediaAdapter(displayId, true), [displayId]);
  const [media, setMedia] = useState<DisplayMediaProjection | null>(null);
  useEffect(() => {
    let active = true;
    let latestRequest = 0;
    setMedia(null);
    const refresh = async () => {
      const request = ++latestRequest;
      try {
        const value = await adapter.projection();
        if (active && request === latestRequest) setMedia(displayWallBackgroundAfterRefresh({ media: value }));
      } catch (error) {
        if (active && request === latestRequest) setMedia(displayWallBackgroundAfterRefresh({ error }));
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => { active = false; latestRequest++; window.clearInterval(timer); };
  }, [adapter, generation]);
  return <DisplayWallBackground media={media} theme={theme} privacyMode={privacyMode}/>;
}

// The day cards already show the dinner. Mount the optional editor only after
// the user opens it, keeping the resting board free of duplicate meal titles.
export function DisplayFamilyDinnerEditor({adapter,localDate}:{adapter:HouseholdBoardAdapter;localDate:string}) {
  const {t}=useI18n();
  const [open,setOpen]=useState(false);
  return <details className="display-dinner-editor" onToggle={event=>setOpen(event.currentTarget.open)}><summary>{t('boardDinners')}</summary>{open&&<HouseholdBoardCards adapter={adapter} localDate={localDate} visibleCards={['dinners']} display/>}</details>;
}

function DisplayRuntime({
  prefs,
  setPrefs,
}: {
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
}) {
  const { t, locale } = useI18n();
  const [initialCache] = useState(readCache);
  const initial = useRef(initialCache);
  const initialSource=useRef(readDisplaySourceEvent());
  if(initial.current&&!sameDisplaySourceEvent(initial.current.sourceEvent,initialSource.current))initial.current=null;
  const [sourceEpoch, setSourceEpoch] = useState(initialSource.current?.epoch??0);
  const sourceEpochRef = useRef(sourceEpoch);
  const sourceStateRef=useRef<DisplaySourceEvent|null>(initialSource.current);
  const cacheReceipt=useRef<string|null>(initial.current?.cacheValue??null);
  const refreshRef=useRef<(policyRetries?:number)=>Promise<void>>(async()=>{});
  const refreshRetryBudget=useRef(1);
  const [policyError,setPolicyError]=useState<unknown>();
  const [coordinationError,setCoordinationError]=useState<unknown>();
  const sourceIdentity = useRef(initial.current?.projection.display.id ?? null);
  const sourceSwitching = useRef(false);
  const [projection, setProjection] = useState<Projection | null>(
    initial.current?.projection ?? null,
  );
  const clock = useRef<CacheClock | null>(initial.current?.clock ?? null);
  const [online, setOnline] = useState(false);
  const onlineRef = useRef(false);
  const [streamLive, setStreamLive] = useState(false);
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [cacheExpired, setCacheExpired] = useState(false);
  const [streamDegraded, setStreamDegraded] = useState(false);
  const streamHealth = useRef(disconnected());
  const refreshAgain = useRef(false);
  const [needsPair, setNeedsPair] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [lastUpdated, setLastUpdated] = useState(
    initial.current?.lastUpdated ?? "",
  );
  const [options, setOptions] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [disconnectError, setDisconnectError] = useState<unknown>();
  const [layout, setLayout] = useState<"board" | "timeline">(() => {
    try {
      return localStorage.getItem("samvev.display.layout") === "timeline"
        ? "timeline"
        : "board";
    } catch {
      return "board";
    }
  });
  const acknowledged = useRef(new Set<string>());
  const requestActive = useRef(false);
  const eventSource = useRef<EventSource | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const hasPaired = useRef(Boolean(initial.current));
  const loseConnection = useCallback(() => {
    streamHealth.current = streamSignal(streamHealth.current, "error");
    setStreamLive(false);
    setStreamDegraded(false);
  }, []);
  const captureSource=useCallback(():RuntimeSourceToken=>({displayId:sourceIdentity.current,epoch:sourceEpochRef.current,generation:generation.current,canonical:sourceStateRef.current}),[]);
  const localCurrent=useCallback((expected:RuntimeSourceToken)=>mounted.current&&isCurrentDisplaySource({displayId:sourceIdentity.current,epoch:sourceEpochRef.current,generation:generation.current},expected)&&sameDisplaySourceEvent(sourceStateRef.current,expected.canonical),[]);
  const clearLocalSource = useCallback((pairAgain: boolean,knownLoss=false,increment=true) => {
    if (increment) generation.current++;
    refreshAgain.current = false;refreshRetryBudget.current=1;
    setProjection(null);clock.current=null;cacheReceipt.current=null;
    setCacheExpired(false);setNeedsPair(pairAgain);setRevoked(knownLoss);
    onlineRef.current=false;setOnline(false);setStreamLive(false);loseConnection();
    acknowledged.current.clear();eventSource.current?.close();eventSource.current=null;
    hasPaired.current=false;
  }, [loseConnection]);
  const coordinationFailed=useCallback((cause:unknown,knownLoss=false)=>{
    sourceSwitching.current=false;setCoordinationError(cause);clearLocalSource(true,knownLoss);setLoading(false);
  },[clearLocalSource]);
  const isSourceCurrent=useCallback((expected:RuntimeSourceToken)=>{
    if(!localCurrent(expected))return false;
    try{return isCurrentDisplayCallback(captureSource(),expected,displaySourceCoordinator.read());}catch(cause){coordinationFailed(cause);return false;}
  },[localCurrent,captureSource,coordinationFailed]);
  const adoptCanonical=useCallback((event:DisplaySourceEvent|null)=>{
    if(sameDisplaySourceEvent(event,sourceStateRef.current))return false;
    sourceStateRef.current=event;sourceEpochRef.current=event?.epoch??0;setSourceEpoch(event?.epoch??0);
    sourceIdentity.current=event?.kind==='authorized'?event.displayId:null;sourceSwitching.current=false;
    if(event?.kind==='revoked'&&!event.displayId)setCoordinationError(new Error('display_source_uncertain'));
    clearLocalSource(event?.kind==='revoked',event?.kind==='revoked'&&Boolean(event.displayId));
    setLoading(event?.kind==='authorized');return true;
  },[clearLocalSource]);
  const reconcileSource=useCallback(()=>{
    try{const current=displaySourceCoordinator.read();adoptCanonical(current);return current;}
    catch(cause){coordinationFailed(cause);return undefined;}
  },[adoptCanonical,coordinationFailed]);
  const clear = useCallback(async(expected:RuntimeSourceToken)=>{
    if(!localCurrent(expected))return;
    const knownLoss=displayCredentialLossKnown(expected.canonical,hasPaired.current);
    try{
      const result=await displaySourceCoordinator.revoke(expected.canonical,()=>localCurrent(expected));
      if(!localCurrent(expected))return;
      if(!result.applied){adoptCanonical(result.event);if(result.event?.kind==='authorized')void refreshRef.current();return;}
      sourceStateRef.current=result.event;sourceEpochRef.current=result.event?.epoch??0;setSourceEpoch(result.event?.epoch??0);sourceIdentity.current=null;
      clearLocalSource(true,knownLoss);setLoading(false);
    }catch(cause){coordinationFailed(cause,knownLoss);}
  },[localCurrent,adoptCanonical,clearLocalSource,coordinationFailed]);
  const refresh:(policyRetries?:number)=>Promise<void>=useCallback(async(policyRetries=1)=>{
    if(sourceSwitching.current)return;
    if(requestActive.current){refreshAgain.current=true;refreshRetryBudget.current=Math.min(refreshRetryBudget.current,policyRetries);return;}
    if(reconcileSource()===undefined)return;
    requestActive.current=true;
    const expected=captureSource(),requestEpoch=streamHealth.current.epoch;
    try{
      const p=await api<Projection>('/display/projection');
      const receivedAt=Date.now(),receivedMonotonic=performance.now();
      if(!isSourceCurrent(expected)){if(localCurrent(expected)){const event=reconcileSource();refreshAgain.current=event?.kind==='authorized';}return;}
      const committed=await displaySourceCoordinator.saveProjection(expected.canonical,{projection:p,savedAt:receivedAt,lastUpdated:p.generatedAt},()=>localCurrent(expected));
      if(!localCurrent(expected))return;
      if(!committed.applied||!displaySourceCoordinator.current(committed.event)){adoptCanonical(displaySourceCoordinator.read());refreshAgain.current=true;return;}
      if(!sameDisplaySourceEvent(committed.event,sourceStateRef.current))adoptCanonical(committed.event);
      if(committed.event?.kind==='authorized')sourceIdentity.current=committed.event.displayId;
      const serverAt=Date.parse(p.serverNow);
      const nextClock={serverAt,monotonicAt:receivedMonotonic,deadline:Math.min(Date.parse(p.cacheUntil),serverAt+900000)};
      if(!Number.isFinite(serverAt)||!Number.isFinite(nextClock.deadline)||serverTime(nextClock,performance.now())>=nextClock.deadline){setCacheExpired(true);setLoading(false);return;}
      clock.current=nextClock;cacheReceipt.current=committed.cacheValue??null;hasPaired.current=true;
      setProjection(p);setCacheExpired(false);setCoordinationError(undefined);setPolicyError(undefined);
      streamHealth.current=projectionRecovered(streamHealth.current,requestEpoch);setStreamLive(streamHealth.current.phase==='live');
      setPrefs({locale:p.display.locale,theme:p.display.theme});setLastUpdated(p.generatedAt);
      setOnline(true);onlineRef.current=true;setNeedsPair(false);setRevoked(false);
    }catch(cause){
      if(!localCurrent(expected))return;
      if(!isSourceCurrent(expected)){const event=reconcileSource();refreshAgain.current=event?.kind==='authorized';return;}
      setOnline(false);onlineRef.current=false;
      if((cause as ApiError).status===409){
        const invalidCache=cacheReceipt.current;clearLocalSource(false,false);const policyGeneration=generation.current;
        try{
          const result=await displaySourceCoordinator.policyChanged(expected.canonical,invalidCache,policyRetries,()=>mounted.current&&generation.current===policyGeneration);
          if(!mounted.current||generation.current!==policyGeneration)return;
          if(!result.applied){adoptCanonical(result.event);refreshAgain.current=result.event?.kind==='authorized';return;}
          if(result.retryBudget!==null){refreshAgain.current=true;refreshRetryBudget.current=result.retryBudget;setLoading(true);}
          else{refreshAgain.current=false;refreshRetryBudget.current=1;setPolicyError(new Error('display_policy_changed'));}
        }catch(failure){if(mounted.current&&generation.current===policyGeneration)setPolicyError(failure);}
      }
      else if([401,403].includes((cause as ApiError).status))await clear(expected);
      else if(!(cause instanceof ApiError))coordinationFailed(cause);
    }finally{
      requestActive.current=false;
      if(mounted.current){setLoading(false);if(refreshAgain.current){refreshAgain.current=false;const budget=refreshRetryBudget.current;refreshRetryBudget.current=1;queueMicrotask(()=>void refreshRef.current(budget));}}
    }
  },[captureSource,localCurrent,isSourceCurrent,reconcileSource,adoptCanonical,clear,clearLocalSource,coordinationFailed,setPrefs]);
  refreshRef.current=refresh;
  const disconnectForReconnect=useCallback(async()=>{
    if(disconnectBusy||!online||sourceSwitching.current)return;
    sourceSwitching.current=true;setDisconnectBusy(true);setDisconnectError(undefined);
    clearLocalSource(false,false);const expected=captureSource();
    try{
      const result=await displaySourceCoordinator.disconnect(expected.canonical,signal=>api('/display/disconnect','POST',{}, {signal}),()=>localCurrent(expected));
      if(!localCurrent(expected))return;
      sourceSwitching.current=false;
      if(!result.applied){adoptCanonical(result.event);if(result.event?.kind==='authorized')void refreshRef.current();return;}
      sourceStateRef.current=result.event;sourceEpochRef.current=result.event?.epoch??0;setSourceEpoch(result.event?.epoch??0);sourceIdentity.current=null;
      clearLocalSource(true,Boolean(expected.canonical?.displayId));setOptions(false);
    }catch(cause){if(localCurrent(expected)){sourceSwitching.current=false;setDisconnectError(cause);if(cause instanceof ApiError)void refreshRef.current();else coordinationFailed(cause);}}
    finally{setDisconnectBusy(false);}
  },[disconnectBusy,online,clearLocalSource,captureSource,localCurrent,adoptCanonical,coordinationFailed]);
  useEffect(()=>subscribeDisplaySourceEvents(()=>{
    const event=reconcileSource();if(event?.kind==='authorized')void refreshRef.current();
  }),[reconcileSource]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (navigator.onLine) void refresh();
    }, 5000);
    const ticker = setInterval(() => {
      setTick((v) => v + 1);
      if (
        clock.current &&
        serverTime(clock.current, performance.now()) >= clock.current.deadline
      ) {
        setProjection(null);
        clock.current = null;
        const expiredCache=cacheReceipt.current;cacheReceipt.current=null;
        if(expiredCache)void displaySourceCoordinator.removeCache(sourceStateRef.current,expiredCache).catch(cause=>coordinationFailed(cause));
        setCacheExpired(true);
        setOnline(false);
        onlineRef.current = false;
        loseConnection();
      }
    }, 1000);
    const offline = () => {
      onlineRef.current = false;
      setOnline(false);
      loseConnection();
      eventSource.current?.close();eventSource.current=null;
    };
    const online = () => {
      loseConnection();
      setStreamEpoch((value) => value + 1);
      void refresh();
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      clearInterval(ticker);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [refresh, loseConnection]);
  useEffect(() => {
    if (!projection || needsPair) return;
    const expected=captureSource();
    const source = new EventSource("/api/v1/display/events");
    eventSource.current = source;
    const currentStream=()=>eventSource.current===source&&isSourceCurrent(expected);
    const signal = (
      kind: "ready" | "heartbeat" | "listener-degraded" | "listener-restored",
      event: Event,
    ) => {
      if (!currentStream()) return;
      let payload: StreamSignal = {};
      try {
        payload = JSON.parse((event as MessageEvent).data);
      } catch {}
      streamHealth.current = streamSignal(streamHealth.current, kind, payload);
      setStreamLive(streamHealth.current.phase === "live");
      setStreamDegraded(streamHealth.current.phase === "degraded");
      if (kind === "ready" || kind === "listener-restored") void refresh();
    };
    source.addEventListener("ready", (event) => signal("ready", event));
    source.addEventListener("heartbeat", (event) => signal("heartbeat", event));
    source.addEventListener("listener-degraded", (event) =>
      signal("listener-degraded", event),
    );
    source.addEventListener("listener-restored", (event) =>
      signal("listener-restored", event),
    );
    source.addEventListener("projection-invalidated", () => {if(currentStream())void refresh();});
    source.addEventListener("authorization-revoked", () => {if(currentStream())void clear(expected);});
    source.onerror = () => {
      if(!currentStream())return;
      streamHealth.current = streamSignal(streamHealth.current, "error");
      setStreamLive(false);
      void refresh();
    };
    return () => {
      source.close();
      if(eventSource.current===source){loseConnection();eventSource.current=null;}
    };
  }, [
    projection?.display.id,
    needsPair,
    clear,
    refresh,
    loseConnection,
    streamEpoch,sourceEpoch,captureSource,isSourceCurrent,
  ]);
  const cards =
    projection && clock.current
      ? currentCards(projection, clock.current, performance.now()).sort(
          (a, b) =>
            Number(b.importance === "attention") -
              Number(a.importance === "attention") ||
            Date.parse(a.publishAt) - Date.parse(b.publishAt),
        )
      : [];
  useEffect(() => {
    if (!online || !projection || !clock.current) return;
    let cancelled = false;
    const expected=captureSource(),ackClock=clock.current;
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (
          cancelled || !isSourceCurrent(expected) ||
          !onlineRef.current ||
          document.visibilityState !== "visible"
        )
          return;
        for (const card of cards) {
          const key = `${projection.display.id}:${card.id}:${card.revision}`;
          if (acknowledged.current.has(key)) continue;
          const element = document.querySelector(
            `[data-card-id="${CSS.escape(card.id)}"] .display-card-body`,
          );
          if (!element) continue;
          const rect = element.getBoundingClientRect();
          if (
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.bottom <= 0 ||
            rect.top >= innerHeight - Math.min(24, rect.height) ||
            rect.right <= 0 ||
            rect.left >= innerWidth
          )
            continue;
          acknowledged.current.add(key);
          void api("/display/render-ack", "POST", {
            cardId: card.id,
            revision: card.revision,
            renderedAt: new Date(
              serverTime(ackClock, performance.now()),
            ).toISOString(),
          }).catch((e) => {
            if(!isSourceCurrent(expected))return;
            acknowledged.current.delete(key);
            if ([401,403].includes((e as ApiError).status))void clear(expected);
          });
        }
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [
    cards.map((c) => `${c.id}:${c.revision}`).join(","),
    online,
    projection?.display.id,
    tick,sourceEpoch,captureSource,isSourceCurrent,clear,
  ]);
  const hub = projection && clock.current ? currentHub(projection, clock.current, performance.now()) : undefined;
  const selectedCards=projection?.setup?.cardOrder??[];
  const wallBackgroundGeneration = projection ? displayWallBackgroundGeneration(projection, sourceEpoch) : "";
  const hasExplicitDayPair=Boolean(projection&&!projection.display.privacyMode&&projection.setup?.cards.includes("today")&&projection.setup?.cards.includes("tomorrow"));
  const activityScope:DisplayActivityScope|null=projection&&clock.current?{generation:JSON.stringify([sourceEpoch,projection.display.id,projection.setup?.id,projection.display.privacyMode,projection.generatedAt]),clock:clock.current,maxAgeMs:projection.maxStaleSeconds*1000}:null;
  const displayNow=clock.current?serverTime(clock.current,performance.now()):Number.NaN;
  const zone = projection?.display.timezone ?? "UTC";
  const displayLocalDate=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(Number.isFinite(displayNow)?displayNow:Date.now()));
  const birthdaySnapshotDay=projection?.birthdays?.localDate??(projection?.generatedAt?wallInput(projection.generatedAt,zone).slice(0,10):displayLocalDate);
  const displayBirthdays=projection?visibleDisplayBirthdays(projection.birthdays?.mode,advanceHomeBirthdays(projection.birthdays?.entries??projection.familyLayout?.upcomingBirthdays??[],birthdaySnapshotDay,displayLocalDate)):[];
  const familyPeople = [...new Map([...(projection?.familyLayout?.people ?? []), ...(hub?.people ?? [])].map(person => [person.id, person])).values()];
  const familySchoolActivities=(projection?.schoolActivities??[]).filter(activity=>activity.type==="school").flatMap(activity=>activity.personIds.map(personId=>({...activity,personId})));
  const familyCardPlan=displayFamilyCardPlan(selectedCards,projection?.setup?.familyLayoutEnabled===true,projection?.display.privacyMode===true);
  const familyHasContent=displayFamilyContentVisible(familyCardPlan.familyLayout,familyPeople.length,cards.length,hub?.items.length??0,displayBirthdays.length);
  const showFamily=familyCardPlan.familyLayout;
  const familyDisplay=showFamily||Boolean(familyCardPlan.peopleCard&&!projection?.display.privacyMode);
  const displayChrome=displayChromePlan(familyDisplay);
  const displayBoardAdapter=useMemo(()=>projection?displayHouseholdBoardAdapter(projection.display.id,
    {groceries:projection.householdBoards?.readable?.groceries===true,dinners:projection.householdBoards?.readable?.dinners===true},
    {groceries:online&&!projection.display.privacyMode&&projection.householdBoards?.writable?.groceries===true,dinners:online&&!projection.display.privacyMode&&projection.householdBoards?.writable?.dinners===true}
  ):null,[projection?.display.id,projection?.display.privacyMode,projection?.householdBoards?.readable?.groceries,projection?.householdBoards?.readable?.dinners,projection?.householdBoards?.writable?.groceries,projection?.householdBoards?.writable?.dinners,online]);
  const paired=useCallback(async(event:DisplaySourceEvent)=>{
    try{if(!displaySourceCoordinator.current(event))return;adoptCanonical(event);setNeedsPair(false);setLoading(true);await refreshRef.current();}
    catch(cause){coordinationFailed(cause);}
  },[adoptCanonical,coordinationFailed]);
  if (needsPair)
    return (
      <Pairing
        key={sourceEpoch}
        prefs={prefs}
        setPrefs={setPrefs}
        revoked={revoked}
        onPaired={paired}
        sourceEvent={sourceStateRef.current}
        sourceError={coordinationError}
      />
    );
  if (loading && !projection)
    return (
      <div className="display-loading">
        <Brand />
        <p role="status">{t("loading")}</p>
      </div>
    );
  return (
    <div
      className={`display-page layout-${layout} ${familyDisplay ? "family-display-page" : ""}`}
      data-timezone={projection?.display.timezone ?? "UTC"}
      data-cache-state={
        projection ? "current" : cacheExpired ? "expired" : "unavailable"
      }
    >
      {projection && !projection.display.privacyMode && <DisplayWallBackgroundLayer key={wallBackgroundGeneration} displayId={projection.display.id} generation={wallBackgroundGeneration} theme={projection.display.theme} privacyMode={projection.display.privacyMode}/>}
      <header className="display-header">
        <div>
          <Brand />
          {displayChrome.displayIdentity&&<div className="display-identity">
            <span>
              {projection?.display.householdName ?? t("displayGreeting")}
            </span>
            <strong>{projection?.display.name ?? t("unknownDisplay")}</strong>
          </div>}
        </div>
        {displayChrome.displayClock&&<div className="display-date">
          <strong>
            {formatDate(Number.isFinite(displayNow)?displayNow:Date.now(), locale, zone, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </strong>
          <span>
            {formatDate(Number.isFinite(displayNow)?displayNow:Date.now(), locale, zone, {
              weekday: "long",
              day: "numeric",
              month: "long",
            })}
          </span>
        </div>}
        <button
          className="icon-button"
          aria-label={t("displayOptions")}
          onClick={() => setOptions(true)}
        >
          <Icon name="settings" />
        </button>
      </header>
      <main className={`display-main ${hasExplicitDayPair?"has-explicit-day-pair":""}`}>
        {Boolean(policyError)&&<div><ErrorNotice error={policyError}/><button className="text-button" type="button" onClick={()=>void refreshRef.current()}>{t("retry")}</button></div>}
        {!familyDisplay && !hub && <div className="display-section-title">
          <div>
            <p className="eyebrow">{t("displayNow")}</p>
            <h1>{t("displayGreeting")}</h1>
          </div>
          <span
            className={`connection-pill ${online ? "" : "stale"}`}
            role="status"
          >
            <span className="live-dot" />
            {t(
              !projection
                ? "reconnecting"
                : online
                  ? streamLive
                    ? "live"
                    : streamDegraded
                      ? "polling"
                      : "reconnecting"
                  : "offline",
            )}
          </span>
        </div>}
        {!online && (
          <div className="notice offline" role="status">
            <Icon name="offline" />
            <div>
              <strong>{t(projection ? "offline" : "cacheCleared")}</strong>
              <p>
                {lastUpdated
                  ? t("offlineSince", {
                      time: formatDate(lastUpdated, locale, zone),
                    })
                  : t("cacheCleared")}
              </p>
            </div>
          </div>
        )}
        {projection && !projection.display.timezone && (
          <p className="field-hint">{t("timezoneFallback")}</p>
        )}
        {showFamily&&<div className="display-ordered-card" style={{order:3}}>{familyHasContent?<FamilyHub key={`family:${sourceEpoch}:${projection!.display.id}:${projection!.setup?.id}:${projection!.display.privacyMode}`} display displayCompactPeople displaySections={{people:true,today:true,tomorrow:true,important:!selectedCards.includes("worth_remembering"),support:!selectedCards.includes("worth_remembering"),environment:selectedCards.includes("external_items"),week:false,next:false}} homeSmartHome={online&&selectedCards.includes("home_assistant")?<DeviceHomeAssistantControls timezone={zone} canAct={projection!.actionAvailability?.homeAssistantControl===true&&online&&!projection!.display.privacyMode} compact/>:undefined} displayDinnersReadable={projection!.householdBoards?.readable?.dinners===true} homePhoto={online&&selectedCards.includes("photos")&&Boolean(projection!.setup?.albumIds?.length)?<DisplayMediaPlayback displayId={projection!.display.id} enabled/>:undefined} birthdays={familyLayoutBirthdayEntries(projection!.birthdays?.mode,displayBirthdays,false)} birthdaySourceLocalDate={displayLocalDate} people={familyPeople} schoolActivities={familySchoolActivities} items={hub?.items??[]} messages={projection!.setup?.cards.includes("household_messages")?cards.map(card => ({id:card.id,body:card.body,importance:card.importance,authorName:card.author,authorPersonId:card.authorPersonId,authorAvatarKey:card.authorAvatarKey,authorPhoto:card.authorPhoto,publishAt:card.publishAt,expiresAt:card.expiresAt,revision:card.revision})):[]} zone={zone} householdName={projection!.display.householdName} now={displayNow} connection={t(online ? streamLive ? "live" : "polling" : "offline")}/>:<section className="hub-panel display-family-empty" role="status"><h2>{t("displayFamilyNoContentTitle")}</h2><p>{t("displayFamilyNoContentBody")}</p></section>}</div>}
        {!showFamily&&projection?.setup?.cards.includes("household_messages")&&cards.length ? (
          <div className="display-cards display-ordered-card" style={{order:selectedCards.indexOf("household_messages")+3}}>
            {layout === "board"
              ? cards.map((card, i) => (
                  <DisplayCard
                    key={card.id}
                    card={card}
                    zone={zone}
                    primary={i === 0}
                  />
                ))
              : Array.from(
                  cards.reduce((groups, card) => {
                    groups.set(card.author, [
                      ...(groups.get(card.author) ?? []),
                      card,
                    ]);
                    return groups;
                  }, new Map<string, Card[]>()),
                ).map(([author, group]) => (
                  <section className="person-column" key={author}>
                    <h2>
                      <Avatar name={author} personId={group?.[0]?.authorPersonId} colorToken={group?.[0]?.authorColorToken} avatarKey={group?.[0]?.authorAvatarKey} photo={group?.[0]?.authorPhoto}/>
                      {author}
                    </h2>
                    {group!
                      .sort(
                        (a, b) =>
                          Date.parse(a.publishAt) - Date.parse(b.publishAt),
                      )
                      .map((card) => (
                        <DisplayCard key={card.id} card={card} zone={zone} />
                      ))}
                  </section>
                ))}
          </div>
        ) : !showFamily&&!projection?.setup?.cards.length ? <Empty title={t("displayEmpty")} body={t("displayEmptyBody")}/> : null}
        {/* Keep the default family board complete; explicitly selected extra
            boards/actions remain reachable below it with their existing grants. */}
        {projection&&selectedCards.map(card=>{
          if(card==='dinners'&&showFamily)return !projection.display.privacyMode&&displayBoardAdapter&&projection.householdBoards?.readable?.dinners===true&&projection.householdBoards?.writable?.dinners===true?<div className="display-ordered-card" key={card} style={{order:selectedCards.indexOf(card)+5}}><DisplayFamilyDinnerEditor key={displayBoardAdapter.scopeKey} adapter={displayBoardAdapter} localDate={displayLocalDate}/></div>:null;
          if(!displaySecondaryCardVisible(card,showFamily,familyHasContent))return null;
          const order=selectedCards.indexOf(card)+(showFamily?5:3);
          if(projection.display.privacyMode&&["external_items","photos","home_assistant","today","tomorrow","week","next","people","worth_remembering","groceries","dinners","plans"].includes(card))return null;
          if(card==="plans"){
            const plans=projection.plans;
            if(!online||!plans?.items.length)return null;
            return <div key={`plans:${sourceEpoch}:${projection.display.id}`} className="display-ordered-card" style={{order}}>
              <DisplayPlanCard plans={plans} originalUrl={plans.originalsAllowed?plan=>plan.originalUrl??`/api/v1/display/plans/${plan.id}/original`:undefined}/>
            </div>;
          }
          if(card==="new_message")return !projection.display.privacyMode?(projection.actionAvailability?.newMessage?<div className="display-ordered-card" key={card} style={{order}}><DisplayMessageComposer key={`${sourceEpoch}:${projection.display.id}`} recipientGeneration={JSON.stringify([sourceEpoch,projection.display.id,projection.setup?.id,projection.display.privacyMode,projection.generatedAt])} online={online} now={displayNow}/></div>:<section className="hub-panel display-selected-card display-ordered-card" key={card} style={{order}} role="status"><h2>{t("newMessage")}</h2><p className="field-hint">{t("displayActionUnavailable")}</p></section>):null;
          if(card==="groceries"||card==="dinners"){
            const readable=projection.householdBoards?.readable?.[card]===true;
            if(!readable&&card==="dinners"&&selectedCards.includes("groceries"))return null;
            return readable&&displayBoardAdapter?<div className="display-ordered-card" key={card} style={{order}}><HouseholdBoardCards adapter={displayBoardAdapter} localDate={displayLocalDate} visibleCards={[card]} display/></div>:<section className="hub-panel display-selected-card display-ordered-card" key={card} style={{order}} role="status"><h2>{t(card==="groceries"?"boardGroceries":"boardDinners")}</h2><p className="field-hint">{t("displayBoardNotShared")}</p></section>;
          }
          if(card==="photos")return showFamily?null:online?<div className="display-ordered-card" key={card} style={{order}}><DisplayMediaPlayback displayId={projection.display.id} enabled/></div>:null;
          if(card==="home_assistant")return showFamily&&familyHasContent?null:online?<div className="display-ordered-card" key={card} style={{order}}><DeviceHomeAssistantControls timezone={zone} canAct={projection.actionAvailability?.homeAssistantControl===true&&online&&!projection.display.privacyMode} compact/></div>:null;
          if(["household_messages","family_layout","new_message"].includes(card))return null;
          if((card==="today"||card==="tomorrow")&&!showFamily){
            const localToday=displayLocalDate;const date=card==="today"?localToday:dateOffset(localToday,1);
            const readiness=displayReadinessCard(selectedCards)===card?projection.contentReadiness?.calendar:undefined;
            return <div className={`display-ordered-card display-day-card display-day-card-${card}`} style={{order}} key={card}>{activityScope&&<DisplayDayCard scope={activityScope} date={date} zone={zone} people={familyPeople} birthdays={displayBirthdays} readiness={readiness} dinnersReadable={projection.householdBoards?.readable?.dinners===true} labelKey={card}/>}</div>
          }
          if(card==="week")return <div className="display-ordered-card" key={card} style={{order}}><HouseholdActivityWeek localDate={displayLocalDate} zone={zone} people={familyPeople} display now={displayNow} householdBoardsReadableDinners={projection.householdBoards?.readable?.dinners===true} showNextActivity={false}/></div>;
          if(card==="next")return <div className="display-ordered-card" key={card} style={{order}}>{activityScope&&<DisplayNextActivity scope={activityScope} zone={zone} people={familyPeople}/>}</div>;
          if(card==="people")return !familyCardPlan.peopleCard?null:<div className="display-ordered-card" style={{order}} key={card}><FamilyHub display displayCompactPeople displaySections={{people:true,today:false,tomorrow:false,important:false,messages:false,support:false,week:false,environment:false,next:false}} people={familyPeople} schoolActivities={familySchoolActivities} items={[]} messages={[]} birthdays={displayBirthdays} birthdaySourceLocalDate={displayLocalDate} zone={zone} householdName={projection.display.householdName} now={displayNow}/></div>;
          if(card==="external_items"){
            const calendarItems=displaySecondaryCalendarItems(hub?.items??[],showFamily,displayLocalDate,zone);
            const readiness=projection.contentReadiness?.calendar;
            // The family board already shows these calendar items; an empty "nothing here" card would contradict it.
            if(showFamily&&!calendarItems.length&&(hub?.items??[]).some(item=>item.metadata?.calendar))return null;
            return <section className="hub-panel display-selected-card display-ordered-card" style={{order}} key={card}><h2>{t("externalItems")}</h2>{calendarItems.length?calendarItems.map(item=><article key={item.id}><strong>{item.title}</strong></article>):<p className="field-hint" role="status">{t(calendarEmptyMessage(readiness))}</p>}</section>;
          }
          if(!hub)return null;
          if(card==="worth_remembering")return <section className="hub-panel display-selected-card display-ordered-card" style={{order}} key={card}><h2>{t("worthRemembering")}</h2>{hub.items.filter(item=>item.kind==="summary"||item.kind==="list").slice(0,8).map(item=><article key={item.id}><strong>{item.title}</strong>{item.body&&<p>{item.body}</p>}</article>)}</section>;
          return null;
        })}
      </main>
      {!familyDisplay&&<footer className="display-footer">
        <span>
          <Icon name="shield" />
          {t("displayEffectiveAccessHint")}
        </span>
        <span>
          {lastUpdated
            ? t("updated", {
                time: formatDate(lastUpdated, locale, zone, {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              })
            : t("reconnecting")}
        </span>
      </footer>}
      {options && (
        <Dialog title={t("displayOptions")} onClose={() => setOptions(false)}>
          {projection && <section className="display-session-details">
            <p><strong>{t("displayConnectedAs",{name:projection.display.name})}</strong></p>
            <p>{t("displaySetup")}: {projection.display.setupName??t("defaultDisplaySetup")}</p>
            <p className="notice" role="status">{t(calendarReadinessMessage(projection.contentReadiness?.calendar))}</p>
            <p className="field-hint" role="status">{t(online?streamLive?"live":"polling":"offline")}</p>
            <p>{t("displayEffectiveAccessHint")}</p>
            <p role="status">{lastUpdated?t("updated",{time:formatDate(lastUpdated,locale,zone)}):t("reconnecting")}</p>
          </section>}
          <p className="field-hint">
            {t("displayTheme")} · {t("displayLocale")}
          </p>
          <p>{t("restrictedNotice")}</p>
          {!familyDisplay && !hub && <label className="field">
            <span>{t("displayLayout")}</span>
            <select
              value={layout}
              onChange={(e) => {
                const v = e.target.value as "board" | "timeline";
                setLayout(v);
                try {
                  localStorage.setItem("samvev.display.layout", v);
                } catch {}
              }}
            >
              <option value="board">{t("board")}</option>
              <option value="timeline">{t("timeline")}</option>
            </select>
          </label>}
          <button
            className="button"
            onClick={() => {
              void document.documentElement
                .requestFullscreen?.()
                .catch(() => undefined);
              setOptions(false);
            }}
          >
            {t("fullScreen")}
          </button>
          <ErrorNotice error={disconnectError??coordinationError}/>
          <p className="field-hint">{t("displayReconnectPhysicalHint")}</p>
          <button className="button danger" type="button" disabled={!online||disconnectBusy||!projection} onClick={()=>void disconnectForReconnect()}>{disconnectBusy?t("displayDisconnecting"):t("displayReconnectPhysical")}</button>
        </Dialog>
      )}
    </div>
  );
}
function DisplayMessageComposer({online,now,recipientGeneration}:{online:boolean;now:number;recipientGeneration:string}){
 const {t}=useI18n();const {run,busy,error}=useAction();const [recipientState,setRecipientState]=useState<{generation:string;value:DisplayMessageRecipients|null;error:unknown}|null>(null);const [retry,setRetry]=useState(0);const [body,setBody]=useState("");const [personIds,setPersonIds]=useState<string[]>([]);const [displayIds,setDisplayIds]=useState<string[]>([]);const pending=useRef<PendingDisplayMessage|null>(null);const inFlight=useRef(false);const currentGeneration=useRef(recipientGeneration);currentGeneration.current=recipientGeneration;
 // The projection omits recipient policy revisions. Hide earlier labels in the
 // render itself; keep the body mounted while the current allowlist is read.
 const currentRecipients=recipientState?.generation===recipientGeneration?recipientState:null;
 const targets=currentRecipients?.value??null;const targetsError=currentRecipients?.error;
 const audience=targets?permittedDisplayMessageAudience({personIds,displayIds},targets):{personIds:[],displayIds:[]};
 useEffect(()=>{
  let active=true;const generation=recipientGeneration;
  if(online)void api<DisplayMessageRecipients>("/display/message-recipients").then(value=>{
   if(!active||currentGeneration.current!==generation)return;
   if(pending.current&&!displayMessageAudienceAllowed(pending.current.payload.audience,value))pending.current=null;
   setPersonIds(previous=>permittedDisplayMessageAudience({personIds:previous,displayIds:[]},value).personIds);
   setDisplayIds(previous=>permittedDisplayMessageAudience({personIds:[],displayIds:previous},value).displayIds);
   setRecipientState({generation,value,error:null});
  }).catch(cause=>{
   if(!active||currentGeneration.current!==generation)return;
   if([401,403,404].includes((cause as ApiError).status)){pending.current=null;setPersonIds([]);setDisplayIds([])}
   setRecipientState({generation,value:null,error:cause});
  });
  return()=>{active=false};
 },[online,retry,recipientGeneration]);
 const send=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();if(!online||!targets||inFlight.current||!Number.isFinite(now)||!body.trim()||(!audience.personIds.length&&!audience.displayIds.length))return;
  inFlight.current=true;let succeeded=false;
  try{const previous=pending.current&&displayMessageAudienceAllowed(pending.current.payload.audience,targets)?pending.current:null;pending.current=pendingDisplayMessage(previous,{body,...audience},now,secureUuid);const request=pending.current;await run(async()=>{await api("/display/messages","POST",request.payload);succeeded=true});}
  finally{inFlight.current=false;}
  if(succeeded){pending.current=null;setBody("");setPersonIds([]);setDisplayIds([])}
 };
 return <form className="hub-panel display-message-compose" onSubmit={event=>void send(event)}><h2>{t("newMessage")}</h2><fieldset className="form-stack" style={{border:0,padding:0,margin:0,minWidth:0}} disabled={!online||busy}><label className="field"><span>{t("messageBody")}</span><textarea maxLength={1000} value={body} onChange={e=>setBody(e.target.value)} required/></label><fieldset aria-busy={!targets&&!targetsError}><legend>{t("displayMessagePeopleRecipients")}</legend>{targets?.people.map(person=><Check key={person.id} label={person.displayName} checked={audience.personIds.includes(person.id)} onChange={checked=>setPersonIds(previous=>checked?[...new Set([...previous,person.id])]:previous.filter(id=>id!==person.id))}/>)}</fieldset><fieldset aria-busy={!targets&&!targetsError}><legend>{t("displayMessageDisplayRecipients")}</legend>{targets?.displays.map(display=><Check key={display.id} label={display.name} checked={audience.displayIds.includes(display.id)} onChange={checked=>setDisplayIds(previous=>checked?[...new Set([...previous,display.id])]:previous.filter(id=>id!==display.id))}/>)}</fieldset>{!targets&&!targetsError&&<p className="field-hint" role="status">{t("loading")}</p>}<button className="button primary" disabled={!targets||!body.trim()||(!audience.personIds.length&&!audience.displayIds.length)}>{t("send")}</button></fieldset><ErrorNotice error={error??targetsError}/>{Boolean(targetsError)&&<button type="button" className="text-button" disabled={!online||busy} onClick={()=>setRetry(value=>value+1)}>{t("retry")}</button>}</form>
}

type ActivityLoad<T>={value:T;serverNow:string};
type ActivityState<T>={generation:string;snapshot:DisplayActivitySnapshot<T>|null;error:unknown;loaded:boolean};
function useDisplayActivity<T>(scope:DisplayActivityScope,read:(isCurrent:()=>boolean)=>Promise<ActivityLoad<T>|null>,dependencies:unknown[]){
 const [state,setState]=useState<ActivityState<T>|null>(null),[retry,setRetry]=useState(0),[refreshTick,setRefreshTick]=useState(0);
 useEffect(()=>{const timer=window.setInterval(()=>setRefreshTick(value=>value+1),30_000);return()=>window.clearInterval(timer)},[]);
 useEffect(()=>{
  let active=true;const generation=scope.generation;
  // A new projection must never paint data fetched under older grants. Keep
  // same-generation errors visible during retry; success alone clears them.
  setState(previous=>previous?.generation===generation?previous:{generation,snapshot:null,error:null,loaded:false});
  void read(()=>active).then(result=>{
   if(!active||!result)return;
   const snapshot=snapshotDisplayActivity(scope,result.value,result.serverNow,performance.now());
   setState({generation,snapshot,error:null,loaded:true});
  }).catch(cause=>{if(active)setState(previous=>({generation,snapshot:displayActivityAfterFailure(previous?.generation===generation?previous.snapshot:null,(cause as ApiError).status),error:cause,loaded:true}))});
  return()=>{active=false};
 },[scope.generation,refreshTick,retry,...dependencies]);
 const current=state?.generation===scope.generation?state:null;
 const snapshot=currentDisplayActivity(current?.snapshot??null,scope,performance.now());
 const now=Math.max(serverTime(scope.clock,performance.now()),snapshot?serverTime(snapshot.clock,performance.now()):Number.NEGATIVE_INFINITY);
 return{value:snapshot?.value,now,loaded:current?.loaded??false,error:current?.error,expired:Boolean(current?.snapshot&&!snapshot),retry:()=>setRetry(value=>value+1)};
}

function DisplayDayCard({scope,date,zone,people,birthdays,readiness,dinnersReadable,labelKey}:{scope:DisplayActivityScope;date:string;zone:string;people:HubPerson[];birthdays:NonNullable<Projection["birthdays"]>["entries"];readiness:CalendarReadiness|undefined;dinnersReadable:boolean;labelKey:"today"|"tomorrow"}){
 const {t,locale}=useI18n();
 type DayValue={activities:HouseholdTimelineActivity[];dinners:Array<{id:string;localDate:string;title:string|null;emoji:string|null;revision:number;cleared:boolean}>};
 const state=useDisplayActivity<DayValue>(scope,async isCurrent=>{
  const rows:HouseholdTimelineActivity[]=[];let cursor:string|null=null,serverNow="";
  for(let page=0;page<10;page++){
   if(!isCurrent())return null;
   const query=new URLSearchParams({from:date,to:date,limit:"50"});if(cursor)query.set("cursor",cursor);
   const result=await api<{activities:HouseholdTimelineActivity[];nextCursor:string|null;serverNow:string}>(`/display/activities?${query}`);
   rows.push(...result.activities);serverNow=result.serverNow;cursor=result.nextCursor;if(!cursor)break;
  }
  if(!isCurrent())return null;
  if(cursor)throw new Error("display_activity_page_limit");
  const dinnerResult=dinnersReadable?await api<{assignments:DayValue["dinners"]}>(`/display/dinners?from=${encodeURIComponent(date)}&to=${encodeURIComponent(date)}`):{assignments:[]};
  return{value:{activities:rows,dinners:dinnerResult.assignments},serverNow};
 },[date,dinnersReadable]);
 const activities=(state.value?.activities??[]).filter(activity=>timelineDayHistoryVisible(activity,state.now));
 const entries=mergeTimelineEntries(activities,state.value?.dinners??[],zone,date,date);
 const birthdaysToday=birthdays?.filter(birthday=>birthday.due===labelKey)??[];
 const heading=t(labelKey==="today"?"hubToday":"hubTomorrow");
 if(state.loaded&&!state.error&&!state.expired&&!entries.length&&!birthdaysToday.length&&(!readiness||readiness==="ready"))return null;
 return <section className="hub-panel display-selected-card" aria-label={heading} aria-busy={!state.loaded}><h2>{heading}</h2><DisplayDayCardContent date={date} zone={zone} people={people} birthdays={birthdays} labelKey={labelKey} now={state.now} activities={activities} dinners={state.value?.dinners??[]} readiness={readiness} empty={!entries.length&&!birthdaysToday.length}/>{Boolean(state.error||state.expired)&&<><ErrorNotice error={state.error}/>{state.expired&&<p className="field-hint" role="status">{t("cacheCleared")}</p>}<button type="button" className="text-button" onClick={state.retry}>{t("retry")}</button></>}{!state.loaded&&<p className="field-hint">{t("loading")}</p>}<span className="sr-only">{formatDate(`${date}T12:00:00Z`,locale,"UTC",{dateStyle:"full"})}</span></section>;
}

/** Shared day-card contents for live and administrator preview projections. */
export function DisplayDayCardContent({date,zone,people,birthdays,labelKey,now,activities,dinners,readiness,empty}:{date:string;zone:string;people:HubPerson[];birthdays:NonNullable<Projection["birthdays"]>["entries"];labelKey:"today"|"tomorrow";now:number;activities:HouseholdTimelineActivity[];dinners:Array<{id:string;localDate:string;title:string|null;emoji:string|null;revision:number;cleared:boolean}>;readiness:CalendarReadiness|undefined;empty:boolean}){
 const {t}=useI18n();
 const birthdaysToday=birthdays.filter(birthday=>birthday.due===labelKey);
 const entries=mergeTimelineEntries(activities,dinners,zone,date,date);
 if(empty&&(!readiness||readiness==="ready"))return null;
 return <>{birthdaysToday.map(person=><p className="hub-person-birthday" data-review-private="birthday-name" key={person.personId}>🎂 {person.displayName}</p>)}{entries.map(entry=>entry.kind==="school"?<SchoolActivityCard key={entry.id} activity={entry.activity} people={people} compact now={now} zone={zone}/>:entry.kind==="dinner"?<article className="display-preview-item" key={entry.id}>{entry.emoji} {entry.title}</article>:<DisplayDayCalendarEvent key={entry.id} activity={entry.activity} people={people} zone={zone} now={now}/>)}{empty&&readiness&&readiness!=="ready"&&<p className="field-hint" role="status">{t(calendarReadinessMessage(readiness))}</p>}</>;
}

/** Render only names present in this display's already authorized roster. */
export function DisplayDayCalendarEvent({activity,people,zone,now}:{activity:Extract<HouseholdTimelineActivity,{type:"calendar"}>;people:HubPerson[];zone:string;now:number}){
 const {t,locale}=useI18n();
 const allDay=Boolean(activity.metadata.calendar&&activity.metadata.allDay);
 const targetNames=people.filter(person=>activity.personIds.includes(person.id)).map(person=>person.displayName).join(" · ")||(activity.metadata.calendar?.subjectHousehold?t("hubFamily"):"");
 return <article className="display-preview-item"><strong>{activity.title}</strong>
  {activity.startsAt&&<p><time dateTime={activity.startsAt}>{allDay&&<span className="sr-only">{t("hubAllDay")} </span>}{formatCalendarEventRange(activity.startsAt,activity.endsAt,locale,zone,allDay)}</time></p>}
  {targetNames&&<p className="field-hint">{targetNames}</p>}
  {calendarActivityEnded(activity.startsAt,activity.endsAt,allDay,now,zone)&&<small className="hub-ended-label">{t("hubEnded")}</small>}
  {typeof activity.body==="string"&&<p>{activity.body}</p>}
 </article>;
}

function DisplayNextActivity({scope,zone,people}:{scope:DisplayActivityScope;zone:string;people:HubPerson[]}){
 const state=useDisplayActivity<HouseholdTimelineActivity|null>(scope,async()=>{
  const result=await api<{activity:HouseholdTimelineActivity|null;serverNow:string}>("/display/activities/next");return{value:result.activity,serverNow:result.serverNow};
 },[]);
 const activity=state.value&&displayActivityVisible(state.value,state.now,zone,true)&&timelineActivityVisible(state.value,state.now,zone,true)?state.value:null;
 const expired=state.expired||Boolean(state.value&&!activity);
 return <DisplayNextActivitySnapshot activity={activity} zone={zone} people={people} now={state.now} loading={!state.loaded} error={state.error} expired={expired} onRetry={state.retry}/>;
}

export function DisplayNextActivitySnapshot({activity,zone,people,now,loading=false,error,expired=false,onRetry}:{activity:HouseholdTimelineActivity|null;zone:string;people:HubPerson[];now:number;loading?:boolean;error?:unknown;expired?:boolean;onRetry?:()=>void}){
 const {t,locale}=useI18n();
 const currentActivity=activity&&displayActivityVisible(activity,now,zone,true)&&timelineActivityVisible(activity,now,zone,true)?activity:null;
 const activityPeople=currentActivity?.personIds?.map(id=>people.find(person=>person.id===id)).filter((person):person is HubPerson=>Boolean(person))??[];
 const targetNames=activityPeople.map(person=>person.displayName).join(" · ")||(currentActivity?.type==="calendar"&&currentActivity.metadata.calendar?.subjectHousehold?t("hubFamily"):"");
 return <section className="hub-panel display-selected-card" aria-label={t("next")} aria-busy={loading}><h2>{t("next")}</h2>{currentActivity?.type==="school"?<SchoolActivityCard activity={currentActivity} people={people} compact zone={zone}/>:currentActivity?.type==="calendar"?<article><strong>{currentActivity.title}</strong>{targetNames&&<p>{targetNames}</p>}{currentActivity.startsAt&&<p>{currentActivity.metadata.allDay&&<span className="sr-only">{t("hubAllDay")} </span>}{formatCalendarEventRange(currentActivity.startsAt,currentActivity.endsAt,locale,zone,Boolean(currentActivity.metadata.calendar&&currentActivity.metadata.allDay))}</p>}</article>:null}{Boolean(error||expired)&&<><ErrorNotice error={error}/>{expired&&<p className="field-hint" role="status">{t("cacheCleared")}</p>}{onRetry&&<button type="button" className="text-button" onClick={onRetry}>{t("retry")}</button>}</>}{!currentActivity&&!error&&!expired&&<p className="field-hint">{loading?t("loading"):t("displayNextEmpty")}</p>}</section>;
}

export function DisplayCard({
  card,
  zone,
  primary = false,
}: {
  card: Card;
  zone: string;
  primary?: boolean;
}) {
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const bodyElement = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const element = bodyElement.current;
    if (!element || expanded) return;
    const measure = () =>
      setOverflow(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [card.body, expanded]);
  return (
    <article
      data-card-id={card.id}
      className={`display-card ${card.importance} ${primary ? "primary-card" : ""}`}
    >
      <div className="display-card-top">
        <span className={`message-type ${card.importance}`}>
          <Icon name={card.importance === "attention" ? "sun" : "message"} />
          {t(card.importance)}
        </span>
        <span>
          {formatDate(card.publishAt, locale, zone, {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      </div>
      <p
        ref={bodyElement}
        className={`display-card-body ${expanded ? "expanded" : ""}`}
      >
        {card.body}
      </p>
      {(overflow || expanded) && (
        <button
          className="text-button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "readLess" : "readMore")}
        </button>
      )}
      <div className="display-card-meta">
        <Avatar name={card.author} personId={card.authorPersonId} colorToken={card.authorColorToken} avatarKey={card.authorAvatarKey} photo={card.authorPhoto}/>
        <strong>{t("from", { name: card.author })}</strong>
        <span className="display-until">
          <Icon name="clock" />
          {t("until", {
            time: formatDate(card.expiresAt, locale, zone, {
              hour: "2-digit",
              minute: "2-digit",
            }),
          })}
        </span>
      </div>
    </article>
  );
}
function Pairing({
  prefs,
  setPrefs,
  revoked,
  onPaired,sourceEvent,sourceError,
}: {
  prefs: Preferences;
  setPrefs: (p: Preferences) => void;
  revoked: boolean;
  onPaired: (event:DisplaySourceEvent) => Promise<void>;
  sourceEvent:DisplaySourceEvent|null;sourceError:unknown;
}) {
  const { t, locale } = useI18n();
  const { error, busy, run, setError } = useAction();
  const [pair, setPair] = useState<{
    pairingId: string;
    code: string;
    expiresAt: string;
  } | null>(null);
  const verifier = useRef("");
  const [expired, setExpired] = useState(false);
  const redeemActive = useRef(false);
  const pollGeneration = useRef(0);
  const startGeneration=useRef(0),pairMounted=useRef(true);
  useEffect(()=>{pairMounted.current=true;return()=>{pairMounted.current=false;startGeneration.current++;};},[]);
  const generate = () =>
    void run(async () => {
      const start=++startGeneration.current;
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const nextVerifier = btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
      const hash = sha256(new TextEncoder().encode(nextVerifier));
      const verifierHash = Array.from(hash, (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      const next = await api<{
        pairingId: string;
        code: string;
        expiresAt: string;
      }>("/display/pairing/start", "POST", { verifierHash });
      if(!pairMounted.current||start!==startGeneration.current)return;
      verifier.current=nextVerifier;setPair(next);
      setExpired(false);
    });
  useEffect(() => {
    if (!pair || expired) return;
    const currentPoll = ++pollGeneration.current;
    let active = true;
    const timer = setInterval(async () => {
      if (Date.now() >= Date.parse(pair.expiresAt)) {
        setExpired(true);
        verifier.current = "";
        return;
      }
      if (redeemActive.current || !navigator.onLine) return;
      try {
        const status = await api<{ approved: boolean; expired: boolean }>(
          `/display/pairing/${pair.pairingId}/status`,
        );
        if (!active || currentPoll !== pollGeneration.current) return;
        if (status.expired) {
          setExpired(true);
          verifier.current = "";
        } else if (status.approved) {
          redeemActive.current = true;
          try {
            const redeemed=await displaySourceCoordinator.redeem(sourceEvent,async signal=>{
              if(Date.now()>=Date.parse(pair.expiresAt))throw new Error('pairing_expired');
              return api<{id:string}>('/display/pairing/redeem','POST',{pairingId:pair.pairingId,verifier:verifier.current},{signal});
            },()=>active&&pairMounted.current&&currentPoll===pollGeneration.current);
            if(!redeemed.applied||!redeemed.event||!canCompleteDisplayPairing(redeemed.event,displaySourceCoordinator.read(),active&&pairMounted.current&&currentPoll===pollGeneration.current))return;
            verifier.current='';await onPaired(redeemed.event);
          } finally {
            redeemActive.current = false;
          }
        }
      } catch (error) {
        if (active && currentPoll === pollGeneration.current) setError(error);
        redeemActive.current = false;
      }
    }, 2000);
    return () => { active = false; pollGeneration.current++; clearInterval(timer); };
  }, [pair, expired, onPaired, setError,sourceEvent]);
  return (
    <div className="public-page pairing-page">
      <header className="public-header">
        <Brand />
        <PrefControls prefs={prefs} onChange={setPrefs} />
      </header>
      <main className="pairing-main">
        <div className="pairing-symbol">
          <Icon name="display" size={60} />
        </div>
        <p className="eyebrow">{t("pairingEyebrow")}</p>
        <h1>{t("pairingTitle")}</h1>
        <p className="lead">{t("pairingBody")}</p>
        {revoked && <p className="notice">{t("revokedNotice")}</p>}
        {pair && !expired ? (
          <>
            <div
              className="pairing-code"
              aria-label={t("pairingCode")}
              data-testid="pairing-code"
            >
              {pair.code}
            </div>
            <p className="waiting">
              <span className="live-dot" />
              {t("waitingApproval")}
            </p>
            <p>
              {t("codeExpires", {
                time: formatDate(
                  pair.expiresAt,
                  locale,
                  Intl.DateTimeFormat().resolvedOptions().timeZone,
                  { hour: "2-digit", minute: "2-digit" },
                ),
              })}
            </p>
          </>
        ) : (
          <>
            <p>{expired ? t("codeExpired") : ""}</p>
            <button
              className="button primary"
              disabled={busy}
              onClick={generate}
            >
              {t(expired ? "regenerate" : "generateCode")}
              <Icon name="arrow" />
            </button>
          </>
        )}
        <ErrorNotice error={sourceError??error} />
        <p className="restricted-note">
          <Icon name="shield" />
          {t("restrictedNotice")}
        </p>
      </main>
    </div>
  );
}
