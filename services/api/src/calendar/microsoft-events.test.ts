import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { MicrosoftCalendarWriter, microsoftCivilDate, requireEtag } from './microsoft-events.ts';
import { DefaultCalendarTransport, type CalendarEvent } from './service.ts';
import { canonicalCalendarEvent } from './ics-parser-core.ts';

const originalFetch = globalThis.fetch, etag = 'W/"synthetic-1"', writer = new MicrosoftCalendarWriter();
const stored = { '@odata.etag': etag, id: 'event/1', subject: 'Synthetic dentist', start: { dateTime: '2026-12-20T10:00:00.0000000' }, end: { dateTime: '2026-12-20T11:00:00.0000000' }, isAllDay: false, isOrganizer: true, attendees: [], location: { displayName: 'Synthetic room' }, type: 'singleInstance' };
const draft = { title: 'Synthetic dentist', start: '2026-12-20T10:00:00.000Z', end: '2026-12-20T11:00:00.000Z', allDay: false, location: 'Synthetic room' };
let calls: Array<{ method: string; url: string; headers: Record<string, string>; body: any }> = [];
function respond(event: object, status = 200) {
  calls = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (init.method === 'GET') return Response.json(event);
    return status === 204 ? new Response(null, { status }) : Response.json({ error: { message: 'private provider detail' } }, { status });
  }) as typeof fetch;
}
const reason = (expected: string) => (error: any) => error.details?.reason === expected && !JSON.stringify(error.details).includes('private');
afterEach(() => { globalThis.fetch = originalFetch; });

test('an update sends only changed fields and the version the user saw', async () => {
  respond(stored);
  await writer.update('token', 'cal/1', 'event/1', etag, { ...draft, title: 'Moved dentist' });
  assert.deepEqual(calls.map((call) => call.method), ['GET', 'PATCH']);
  assert.equal(calls[1]!.url, 'https://graph.microsoft.com/v1.0/me/calendars/cal%2F1/events/event%2F1');
  assert.equal(calls[1]!.headers['If-Match'], etag);
  assert.deepEqual(calls[1]!.body, { subject: 'Moved dentist' });
  await writer.update('token', 'cal/1', 'event/1', etag, draft);
  assert.equal(calls.length, 3, 'an unchanged form writes nothing');
});

test('a changed event is a conflict before and during the write', async () => {
  respond({ ...stored, '@odata.etag': 'W/"synthetic-2"' });
  await assert.rejects(writer.remove('token', 'cal', 'event', etag), reason('calendar_event_conflict'));
  assert.equal(calls.length, 1);
  respond(stored, 412);
  await assert.rejects(writer.update('token', 'cal', 'event', etag, { ...draft, title: 'x' }), reason('calendar_event_conflict'));
});

test('meetings with participants and series masters are never changed', async () => {
  respond({ ...stored, attendees: [{ emailAddress: { address: 'guest@test.invalid' } }] });
  await assert.rejects(writer.remove('token', 'cal', 'event', etag), reason('calendar_event_has_participants'));
  respond({ ...stored, type: 'seriesMaster' });
  await assert.rejects(writer.remove('token', 'cal', 'event', etag), reason('calendar_event_not_editable'));
  assert.deepEqual(calls.map((call) => call.method), ['GET']);
});

test('provider failures map to clear reasons without provider text', async () => {
  for (const [status, expected] of [[401, 'calendar_reauthorization_required'], [403, 'calendar_write_provider_denied'], [404, 'calendar_event_not_found'], [400, 'calendar_write_rejected'], [503, 'calendar_write_outcome_unknown']] as const) {
    respond(stored, status);
    await assert.rejects(writer.create('token', 'cal', draft, 'request'), reason(expected));
  }
});

test('all-day events keep their civil date in every zone', async () => {
  assert.equal(microsoftCivilDate('2026-12-20T00:00:00.0000000'), '2026-12-20');
  assert.equal(microsoftCivilDate('2026-12-19T23:00:00.0000000'), '2026-12-20');
  assert.equal(microsoftCivilDate('2026-12-20T08:00:00Z'), '2026-12-20');
  respond(stored, 201);
  await writer.create('token', 'cal', { ...draft, allDay: true, start: '2026-12-20', end: '2026-12-21' }, 'request-1');
  assert.deepEqual(calls[0]!.body, { transactionId: 'request-1', subject: 'Synthetic dentist', start: { dateTime: '2026-12-20T00:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-21T00:00:00', timeZone: 'UTC' }, isAllDay: true, location: { displayName: 'Synthetic room' } });
});

test('reading an Outlook calendar with an all-day event gives a valid snapshot event', async () => {
  globalThis.fetch = (async () => Response.json({ value: [{ ...stored, id: 'all-day', iCalUId: 'uid', isAllDay: true, start: { dateTime: '2026-12-20T00:00:00.0000000' }, end: { dateTime: '2026-12-21T00:00:00.0000000' } }] })) as typeof fetch;
  const page = await new DefaultCalendarTransport().listEvents('microsoft', 'token', 'cal', { from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z' });
  const event = page.items[0] as CalendarEvent;
  assert.equal(event.start, '2026-12-20'); assert.equal(event.end, '2026-12-21'); assert.equal(event.providerEventId, 'all-day');
  assert.doesNotThrow(() => canonicalCalendarEvent(event));
});

test('event versions cannot carry header content', () => {
  for (const value of ['W/"a"\r\nX: y', '*', 'plain', '"a b"']) assert.throws(() => requireEtag(value));
  assert.equal(requireEtag(etag), etag);
});
