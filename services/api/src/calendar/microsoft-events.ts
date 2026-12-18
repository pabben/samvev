import { DomainError } from '@samvev/core';
import { boundedResponseText, boundedString, invalidProviderResponse } from './provider-http.ts';

const EVENT_MAX_BYTES = 1024 * 1024;
const EVENT_FIELDS = 'id,subject,start,end,isAllDay,isCancelled,isOrganizer,attendees,location,seriesMasterId,type';
const HALF_DAY_MS = 12 * 3600_000;

/** Timed events use UTC instants. All-day events use civil dates with an exclusive end. */
export interface CalendarEventDraft { title: string; start: string; end: string; allDay: boolean; location: string | null }
export interface MicrosoftEditableEvent extends CalendarEventDraft {
  id: string;
  etag: string;
  recurring: boolean;
  /** Changing or deleting a meeting makes Microsoft notify its participants. */
  blocked: 'calendar_event_has_participants' | 'calendar_event_not_editable' | null;
}

export function microsoftInstant(value: unknown): string {
  const text = boundedString(value, 100)!;
  return /(?:Z|[+-]\d\d:\d\d)$/.test(text) ? text : `${text}Z`;
}

/** An all-day event is a civil date, whichever zone its midnight was expressed in. */
export function microsoftCivilDate(value: unknown): string {
  const time = Date.parse(microsoftInstant(value));
  if (!Number.isFinite(time)) throw invalidProviderResponse();
  return new Date(time + HALF_DAY_MS).toISOString().slice(0, 10);
}

export function requireEtag(value: string): string {
  if (!/^(?:W\/)?"[\x21\x23-\x7e]{1,500}"$/.test(value)) throw new DomainError('VALIDATION_FAILED', 400, { reason: 'calendar_event_version_invalid' });
  return value;
}

function editableEvent(value: Record<string, any>): MicrosoftEditableEvent {
  const allDay = value.isAllDay === true;
  const point = allDay ? microsoftCivilDate : (raw: unknown) => {
    const time = Date.parse(microsoftInstant(raw));
    if (!Number.isFinite(time)) throw invalidProviderResponse();
    return new Date(time).toISOString();
  };
  const blocked = Array.isArray(value.attendees) && value.attendees.length > 0
    ? 'calendar_event_has_participants'
    : value.isOrganizer === false || value.isCancelled === true || value.type === 'seriesMaster' ? 'calendar_event_not_editable' : null;
  return {
    id: boundedString(value.id, 2048)!,
    etag: requireEtag(boundedString(value['@odata.etag'], 600)!),
    title: typeof value.subject === 'string' ? value.subject.slice(0, 2048) : '',
    start: point(value.start?.dateTime), end: point(value.end?.dateTime), allDay,
    location: typeof value.location?.displayName === 'string' && value.location.displayName ? value.location.displayName.slice(0, 1024) : null,
    recurring: typeof value.seriesMasterId === 'string', blocked
  };
}

function graphTime(draft: CalendarEventDraft) {
  const point = (value: string) => ({ dateTime: draft.allDay ? `${value}T00:00:00` : new Date(value).toISOString().slice(0, 19), timeZone: 'UTC' });
  return { start: point(draft.start), end: point(draft.end), isAllDay: draft.allDay };
}

function changedFields(current: CalendarEventDraft, draft: CalendarEventDraft): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (draft.title !== current.title) changes.subject = draft.title;
  if (draft.allDay !== current.allDay || draft.start !== current.start || draft.end !== current.end) Object.assign(changes, graphTime(draft));
  if (draft.location !== current.location) changes.location = { displayName: draft.location ?? '' };
  return changes;
}

/**
 * Writes single events and single occurrences through Microsoft Graph. Every path
 * includes the calendar id, so an event outside the enabled calendar is not found.
 */
export class MicrosoftCalendarWriter {
  async read(accessToken: string, calendarId: string, eventId: string): Promise<MicrosoftEditableEvent> {
    const body = await this.request('GET', this.url(calendarId, eventId, `?$select=${EVENT_FIELDS}`), accessToken);
    return editableEvent(body!);
  }

  async create(accessToken: string, calendarId: string, draft: CalendarEventDraft, requestId: string): Promise<void> {
    await this.request('POST', this.url(calendarId), accessToken, {
      // Microsoft uses transactionId to ignore a repeated create after a lost response.
      transactionId: requestId, subject: draft.title, ...graphTime(draft), ...(draft.location ? { location: { displayName: draft.location } } : {})
    });
  }

  async update(accessToken: string, calendarId: string, eventId: string, etag: string, draft: CalendarEventDraft): Promise<void> {
    const changes = changedFields(await this.current(accessToken, calendarId, eventId, etag), draft);
    if (Object.keys(changes).length) await this.request('PATCH', this.url(calendarId, eventId), accessToken, changes, etag);
  }

  async remove(accessToken: string, calendarId: string, eventId: string, etag: string): Promise<void> {
    await this.current(accessToken, calendarId, eventId, etag);
    await this.request('DELETE', this.url(calendarId, eventId), accessToken, undefined, etag);
  }

  /** Compared here as well as sent as If-Match, so a stale form never depends on the provider honouring the header. */
  private async current(accessToken: string, calendarId: string, eventId: string, etag: string): Promise<MicrosoftEditableEvent> {
    const event = await this.read(accessToken, calendarId, eventId);
    if (event.blocked) throw new DomainError('CONFLICT', 409, { reason: event.blocked });
    if (event.etag !== etag) throw new DomainError('CONFLICT', 409, { reason: 'calendar_event_conflict' });
    return event;
  }

  private url(calendarId: string, eventId?: string, query = ''): string {
    const base = `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(calendarId)}/events`;
    return eventId === undefined ? base : `${base}/${encodeURIComponent(eventId)}${query}`;
  }

  private async request(method: string, url: string, accessToken: string, body?: unknown, etag?: string): Promise<Record<string, any> | null> {
    let response: Response, text: string;
    try {
      response = await fetch(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: {
          authorization: `Bearer ${accessToken}`, Prefer: 'outlook.timezone="UTC"',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(etag ? { 'If-Match': etag } : {})
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      text = (await boundedResponseText(response, EVENT_MAX_BYTES)).text;
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('MONITOR_SOURCE_UNAVAILABLE', 502, { reason: method === 'GET' ? 'calendar_provider_unavailable' : 'calendar_write_outcome_unknown' });
    }
    if (!response.ok) {
      const reason = response.status === 401 ? 'calendar_reauthorization_required'
        : response.status === 403 ? 'calendar_write_provider_denied'
        : response.status === 404 || response.status === 410 ? 'calendar_event_not_found'
        : response.status === 409 || response.status === 412 ? 'calendar_event_conflict'
        : response.status === 400 ? 'calendar_write_rejected' : undefined;
      if (reason) throw new DomainError('CONFLICT', 409, { reason });
      throw new DomainError('MONITOR_SOURCE_UNAVAILABLE', 502, { reason: response.status >= 500 && method !== 'GET' ? 'calendar_write_outcome_unknown' : 'calendar_provider_unavailable', httpStatus: response.status });
    }
    if (method !== 'GET') return null;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw invalidProviderResponse(); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidProviderResponse();
    return parsed as Record<string, any>;
  }
}
