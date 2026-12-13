import { personColorTokens, type MonitorTaskLifecycle } from "@samvev/contracts";
export type PersonColorToken = typeof personColorTokens[number];
export type Locale = "en" | "nb";
export type Theme = "light" | "dark" | "system";
export interface Membership {
  age_group?: string;
  calendar_access?: boolean;
  id: string;
  household_id: string;
  person_id: string;
  role_preset: string;
  capabilities: string[];
  revision: number;
  household_name: string;
  timezone: string;
  household_locale: Locale;
  display_name: string;
  display_ids: string[];
}
export interface Me {
  account: { installation_id: string; id: string; email: string; locale: Locale; theme: Theme };
  csrfToken: string;
  memberships: Membership[];
}
export interface PersonPhoto { revision:number; url96:string; url512:string }
export interface Person {
  photoRevision?:number; photo?:PersonPhoto|null;
  avatarKey?: string | null;
  colorToken?: PersonColorToken;
  id: string;
  display_name: string;
  age_group: string;
  birth_date?: string | null;
  calculated_age?: number;
  person_revision?: number;
  membership_id: string;
  role_preset: string;
  capabilities: string[];
  revision: number;
  has_login: boolean;
  has_active_login?: boolean;
  account_status?: "profile" | "pending" | "active" | "disabled";
  email: string | null;
  account_id?: string | null;
  account_revision?: number | null;
  display_ids: string[];
}
export interface UpcomingBirthday {
  personId: string;
  displayName: string;
  date: string;
  daysUntil: number;
  ageTurning: number;
}
export interface HouseholdDashboard { upcomingBirthday: UpcomingBirthday | null }
export interface HouseholdSettings { show_upcoming_birthday: boolean; revision: number }
export interface Display {
  planGrant?: import("./plan-display-grant").PlanGrant|null;
  setup_id?:string;
  profile_person_ids?:string[];
  birthday_person_ids?:string[];
  external_items_enabled?: boolean;
  credentialGeneration?: number;
  birthdayMode?: 'off'|'all'|'legacy_selected';
  personIdsOverride?: string[]|null;
  localeOverride?: Locale|null;
  themeOverride?: Theme|null;
  setupName?: string;
  setupDefaults?: { locale: Locale; theme: Theme; personIds: string[] };
  effective?: { locale: Locale; theme: Theme; personIds: string[] };
  contentReadiness?: DisplayContentReadiness;
  id: string;
  name: string;
  locale: Locale;
  theme: Theme;
  privacy_mode: boolean;
  revoked_at: string | null;
  last_seen_at: string | null;
}
export interface DisplayContentReadiness { calendar: 'privacy'|'none_selected'|'external_disabled'|'not_shared'|'ready' }
export interface Message {
  id: string;
  body: string;
  importance: "normal" | "attention";
  audience_household: boolean;
  publish_at: string;
  expires_at: string;
  state: string;
  revision: number;
  author_name: string;
  author_person_id: string;
  can_edit: boolean;
  activity?: {
    action: "edited" | "withdrawn";
    actorName: string;
    occurredAt: string;
  }[];
  person_ids: string[];
  display_ids: string[];
  deliveries: {
    displayId: string;
    state: string;
    deliveredAt: string | null;
    displayedAt: string | null;
    revision: number | null;
  }[];
}
export interface MonitorExecution {
  id: string; taskId: string; taskRevision: number;
  kind: 'interpretation' | 'test' | 'manual' | 'smarter' | 'scheduled';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'superseded';
  progress: { stage: 'queued' | 'preparing' | 'fetching_source' | 'fetching_weather' | 'analyzing' | 'validating' | 'finalizing'; updatedAt: string };
  usesLocalAi: boolean; expectedDurationSeconds: number;
  queuedAt: string; startedAt: string | null; completedAt: string | null;
  resultSummary?: MonitorRunResult | null; errorCode: string | null;
  errorDetails?: Record<string, unknown> | null;
}
export interface MonitorTask {
  subjects:{personIds:string[];revision:number};
  presentation:{kind:'school'|null;schoolEndLocalTime:string|null;revision:number};
  lifecycle: MonitorTaskLifecycle;
  id:string;name:string;instruction:string;sourceUrl:string|null;state:'draft'|'active'|'paused';
  checkIntervalMinutes:number;noticeDaysBefore:number;noticeLocalTime:string;sourceKinds?:Array<'web'|'weather'>;usesSmarterAi:boolean;
  targets:{personIds:string[];displayIds:string[]};interpretedRule:{resultKind?:'events'|'answer';summary:string;eventTypes:string[];keywords:string[];people:string[];noticeDaysBefore:number;noticeLocalTime:string;checkIntervalMinutes:number;schedule?:{kind:'daily';localTime:string;timezone:'Europe/Oslo'};weatherCondition?:{operator:'or';conditions:Array<{kind:'rain'}|{kind:'max_wind_speed';comparison:'gt';thresholdMps:number}>};forecastPeriod?:{period:'today'|'tomorrow'|'date';date?:string;timeWindow:'all'|'night'|'morning'|'afternoon'|'evening'};location?:{query:string;canonicalName?:string;municipality?:string;region?:string;country?:string}}|null;
  events:{date:string;time:string|null;type:string;description:string;actions:string[];who:string[];evidence:{quote:string;sourceUrl:string;claims?:string[];sources?:Array<{quote:string;sourceUrl:string;claims:string[]}>};confidence:number;uncertainty:string|null}[];
  revision:number;approvedRevision:number|null;lastCheckedAt:string|null;nextCheckAt:string|null;lastResult:string|null;lastChangedAt:string|null;errorCode:string|null;
  stats:{checks:number;aiCalls:number;unchanged:number};
  source?:{finalUrl:string|null};
  latestResult?:Omit<MonitorRunResult,'outcome'>|null;
  activeExecution?: MonitorExecution | null;
  latestExecution?: MonitorExecution | null;
}
export interface MonitorSource {
  sourceUrl:string;fetchedAt:string;kind?:'web'|'weather';label?:string;attribution?:string;
  canonicalLocation?:string;validFrom?:string;validTo?:string;forecastUpdatedAt?:string;
}
export interface MonitorRunResult {
  outcome:'changed'|'unchanged';resultKind:'events'|'answer'|null;
  result:{answer?:string;events?:MonitorTask['events'];status?:'none';evidence?:{quote:string;sourceUrl:string};confidence?:number;uncertainty?:string|null}|null;
  sourceUrl:string|null;checkedAt:string;
  sources?:MonitorSource[];
}
export interface Card {
  authorColorToken?: PersonColorToken | null;
  authorPhoto?:PersonPhoto|null;
  authorAvatarKey?: string | null;
  authorPersonId?: string | null;
  id: string;
  kind: string;
  body: string;
  importance: "normal" | "attention";
  author: string;
  publishAt: string;
  expiresAt: string;
  revision: number;
}
export interface Projection {
  plans?: import("./plan-presentation").DisplayPlans;
  setup?: { id?:string; name?:string; cards:string[]; cardOrder:string[]; familyLayoutEnabled:boolean; personIds:string[]; sourceIds:string[]; calendarSourceIds:string[]; sensorIds:string[]; albumIds:string[]; backgroundId:string|null };
  householdBoards?: { groceries?:Array<{id:string;label:string;checked:boolean;revision?:number}>; dinners?:Array<{id:string;localDate:string;title:string|null;emoji?:string|null;revision?:number;cleared?:boolean}>; from?:string; to?:string; readable?: { groceries?: boolean; dinners?: boolean }; writable?: { groceries?: boolean; dinners?: boolean } };
  actionAvailability?: { newMessage?:boolean; homeAssistantControl?:boolean };
  weekActivities?: unknown;
  schoolActivities?: import("./home-types").SchoolTimelineActivity[];
  nextActivity?: unknown;
  media?: import("./media-adapters").DisplayMediaProjection;
  preview?: boolean;
  familyLayout?: { people?: import("./home-types").HubPerson[]; upcomingBirthdays?: import("./home-types").HomeBirthday[] };
  hub?: {people: import("./home-types").HubPerson[];items:import("./home-types").HubItem[]};
  birthdays?: { mode:'off'|'all'|'legacy_selected'; localDate:string; entries:Array<{personId:string;displayName:string;due:'today'|'tomorrow'}> };
  contentReadiness?: DisplayContentReadiness;
  display: {
    id: string;
    name: string;
    householdName: string;
    timezone?: string;
    locale: Locale;
    theme: Theme;
    privacyMode: boolean;
    setupId?: string|null;
    setupName?: string;
  };
  cards: Card[];
  serverNow: string;
  generatedAt: string;
  cacheUntil: string;
  maxStaleSeconds: number;
}
