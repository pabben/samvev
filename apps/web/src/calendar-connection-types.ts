import type {CalendarProvider} from './calendar-provider-config';
export type Bridge='direct'|'spond_calendar'|'spond_home_assistant';
export type Scope={household:boolean;personIds:string[]};
export type Visibility=Scope&{displayIds:string[]};
export type CalendarSource={sourceProvenance?:{entityId?:string;integrationDomain?:string;validatedContractVersion?:string};sourceWarning?:string|null;id:string;externalId:string;name:string;displayName:string|null;enabled:boolean;revision:number;bridgeKind:Bridge;purpose:'calendar'|'waste';available:boolean;freshness?:'pending'|'current'|'stale';lastSyncSucceededAt?:string|null;errorCode?:string|null;sourceIdentityKind:'registry'|'entity'|'provider';lastCompleteWindow:{from:string;to:string}|null;syncWindowDays:{past:number;future:number};appliesTo:Scope;visibility:Visibility};
export type TemperatureSensor={id:string;externalId:string;entityId:string;identityKind:'registry'|'entity';name:string;displayName:string|null;enabled:boolean;order:number;available:boolean;validatedAt:string|null;value:number|null;unit:string|null;status:string;freshness:string;lastReportedAt:string|null;lastUpdatedAt:string|null;lastFetchedAt:string|null;lastSuccessfulPollAt:string|null;errorCode:string|null;visibility:Visibility;revision:number};
export type CalendarSyncErrorDetails =
  | {reason:'calendar_ics_response_too_large';observedBytes?:number;declaredBytes?:number;maxBytes?:number}
  | {reason:'calendar_ics_occurrence_limit';maxOccurrences:number}
  | {reason:'calendar_ha_registry_too_large';maxBytes:number;observedBytes?:number};
export type CalendarConnection={ownerAccountId:string;canShare:boolean;id:string;provider:CalendarProvider;name:string;bridgeKind:Bridge;state:string;replacementRequired?:boolean;replacesConnectionId?:string|null;accountLabel:string|null;revision:number;syncIntervalMinutes?:5|15|30;lastSyncStartedAt:string|null;lastSyncSucceededAt:string|null;nextSyncAt:string|null;errorCode:string|null;lastSyncError?:{failedAt:string;details:CalendarSyncErrorDetails|null}|null;disconnectedAt:string|null;sources:CalendarSource[];temperatureSensors?:TemperatureSensor[]};
