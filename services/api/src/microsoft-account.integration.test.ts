import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { DomainError, tokenHash } from '@samvev/core';
import { AiCredentialVault } from './ai/credential-vault.ts';
import { buildApp } from './app.ts';
import type { MicrosoftIdentity } from './auth/microsoft-identity.ts';
import type { CalendarEventDraft, MicrosoftEditableEvent } from './calendar/microsoft-events.ts';
import { CalendarService, runCalendarSyncBatch, type CalendarAccess, type CalendarTokenSet, type CalendarTransport } from './calendar/service.ts';
import { pool } from './db.ts';
import { migrate } from './db/migrate.ts';

const origin = 'https://samvev.test.invalid';
const password = 'Synthetic-account-password-42';
type Session = { cookie: string; csrf: string };

let app: FastifyInstance, keyDirectory: string, householdId: string, installationId: string;
let owner: Session, adult: Session, manager: Session, child: Session, displayCookie: string, managerPersonId: string;
let identity: MicrosoftIdentity | DomainError = { tenantId: '11111111-1111-4111-8111-111111111111', objectId: '33333333-3333-4333-8333-333333333333', label: 'owner@microsoft.test.invalid' };

const readScopes = ['openid', 'email', 'offline_access', 'Calendars.Read'];
let grantedScopes = readScopes, requestedAccess: CalendarAccess | undefined, refreshedScopes: readonly string[] | undefined, failProvider: DomainError | undefined, failList = false;
const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
type Stored = CalendarEventDraft & { version: number; attendees?: boolean };
const store = new Map<string, Stored>();
const writes: string[] = [];
const versionOf = (event: Stored) => `W/"v${event.version}"`;
const tokens = (): CalendarTokenSet => ({ accessToken: 'synthetic-access-never-log', refreshToken: 'synthetic-refresh-never-log', expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: grantedScopes, providerSubject: 'synthetic-calendar-subject', accountLabel: 'owner@microsoft.test.invalid' });

const transport: CalendarTransport = {
  exchangeCode: async () => tokens(),
  startDeviceCode: async (_config, access) => { requestedAccess = access; return { deviceCode: 'synthetic-device-never-log', userCode: 'ABCD-EFGH', verificationUri: 'https://microsoft.com/devicelogin', expiresIn: 900, intervalSeconds: 5 }; },
  pollDeviceCode: async () => ({ status: 'declined' }),
  refresh: async (_provider, _refresh, _config, _method, scopes) => { refreshedScopes = scopes; if (failProvider) throw failProvider; return tokens(); },
  revoke: async () => 'confirmed',
  listCalendars: async () => ({ items: [{ externalId: 'calendar-a', name: 'Synthetic family', provenance: { canEdit: true } }, { externalId: 'calendar-b', name: 'Synthetic read-only', provenance: { canEdit: false } }] }),
  listEvents: async (_provider, _token, calendarId) => {
    if (failList) throw new Error('synthetic outage');
    return { items: calendarId === 'calendar-a' ? [...store].map(([id, event]) => ({ uid: id, instanceId: id, title: event.title, start: event.start, end: event.end, allDay: event.allDay, cancelled: false, providerEventId: id })) : [] };
  },
  fetchIcs: async () => '',
  microsoftEvents: {
    read: async (_token, calendarId, id): Promise<MicrosoftEditableEvent> => {
      if (failProvider) throw failProvider;
      const event = store.get(id); assert.equal(calendarId, 'calendar-a');
      if (!event) throw new DomainError('CONFLICT', 409, { reason: 'calendar_event_not_found' });
      const { version: _version, attendees, ...draft } = event;
      return { id, etag: versionOf(event), ...draft, recurring: false, blocked: attendees ? 'calendar_event_has_participants' : null };
    },
    create: async (_token, calendarId, draft, requestId) => {
      if (failProvider) throw failProvider;
      assert.equal(calendarId, 'calendar-a'); writes.push('create'); store.set(`event-${requestId}`, { ...draft, version: 1 });
    },
    update: async (_token, _calendar, id, etag, draft) => {
      if (failProvider) throw failProvider;
      const event = store.get(id)!; if (versionOf(event) !== etag) throw new DomainError('CONFLICT', 409, { reason: 'calendar_event_conflict' });
      writes.push('update'); store.set(id, { ...draft, version: event.version + 1 });
    },
    remove: async (_token, _calendar, id, etag) => {
      if (versionOf(store.get(id)!) !== etag) throw new DomainError('CONFLICT', 409, { reason: 'calendar_event_conflict' });
      writes.push('delete'); store.delete(id);
    }
  }
};

const vault = () => new AiCredentialVault(join(keyDirectory, 'key'));
const calendarService = () => new CalendarService(transport, vault());
const cookies = (response: LightMyRequestResponse) => [response.headers['set-cookie'] ?? []].flat().map((part) => part.split(';')[0]).join('; ');
const call = (session: Session | undefined, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, extraCookie = '') => app.inject({
  method, url, headers: { origin, ...(session ? { 'x-csrf-token': session.csrf } : {}), cookie: [session?.cookie, extraCookie].filter(Boolean).join('; ') }, ...(payload ? { payload } : {})
});
const reasonOf = (response: LightMyRequestResponse) => response.json().error.details?.reason;
const audits = async (action: string) => (await pool.query<{ metadata: any; actor_id: string | null }>('SELECT metadata,actor_id FROM audit_events WHERE action=$1 ORDER BY id', [action])).rows;
async function login(email: string): Promise<Session> {
  const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { origin }, payload: { email, password } });
  assert.equal(response.statusCode, 200, response.body);
  return { cookie: cookies(response), csrf: response.json().csrfToken };
}
async function person(displayName: string, ageGroup: string, rolePreset: string, email: string) {
  const response = await call(owner, 'POST', `/api/v1/households/${householdId}/people`, { displayName, ageGroup, rolePreset, displayIds: [], login: { email, password, locale: 'nb', theme: 'system' } });
  assert.equal(response.statusCode, 201, response.body);
  return login(email);
}

/** Starts an attempt and follows the redirect back, returning what the browser then holds. */
async function microsoft(session?: Session) {
  const started = session ? await call(session, 'POST', '/api/v1/me/microsoft/link', { currentPassword: password }) : await call(undefined, 'POST', '/api/v1/auth/microsoft/start', {});
  assert.equal(started.statusCode, 200, started.body);
  const cookieHeader = String(started.headers['set-cookie']);
  assert.match(cookieHeader, /HttpOnly/); assert.match(cookieHeader, /Secure/); assert.match(cookieHeader, /SameSite=Strict/); assert.match(cookieHeader, /Path=\/api\/v1\/auth\/microsoft/);
  const authorization = new URL(started.json().authorizationUrl), state = authorization.searchParams.get('state')!;
  assert.equal(authorization.searchParams.get('redirect_uri'), `${origin}/api/v1/auth/microsoft/callback`);
  const callbackUrl = `/api/v1/auth/microsoft/callback?state=${encodeURIComponent(state)}&code=synthetic-code`;
  const callback = await app.inject({ method: 'GET', url: callbackUrl });
  assert.equal(callback.statusCode, 302);
  const completionToken = decodeURIComponent(String(callback.headers.location).split('#microsoft-login=')[1]!);
  return { state, callbackUrl, completionToken, browser: cookies(started) };
}
const complete = (attempt: { completionToken: string; browser: string }, session?: Session) => call(session, 'POST', '/api/v1/auth/microsoft/complete', { completionToken: attempt.completionToken }, attempt.browser);

before(async () => {
  const guard = new URL(process.env.DATABASE_URL ?? '');
  if (guard.hostname !== 'test-db' || guard.pathname !== '/samvev_test') throw new Error('Microsoft account tests refuse non-isolated DATABASE_URL');
  keyDirectory = await mkdtemp(join(tmpdir(), 'samvev-microsoft-'));
  await migrate(); await pool.query('TRUNCATE installations,pairing_requests,rate_limits RESTART IDENTITY CASCADE');
  app = await buildApp({ calendarTransport: transport, microsoftLoginTransport: { exchange: async () => { if (identity instanceof DomainError) throw identity; return identity; } }, aiKeyFile: join(keyDirectory, 'key'), runtimeConfig: { publicOrigin: origin, secureCookies: true, trustProxy: false } });
  const begin = await app.inject({ method: 'POST', url: '/api/v1/setup/begin', headers: { origin } });
  const claim = await app.inject({ method: 'POST', url: '/api/v1/setup/claim', headers: { origin }, payload: { claimToken: begin.json().claimToken, owner: { displayName: 'Synthetic Owner', email: 'owner@test.invalid', password }, household: { name: 'Synthetic home', timezone: 'Europe/Oslo', locale: 'nb' }, preferences: { locale: 'nb', theme: 'system' } } });
  assert.equal(claim.statusCode, 200, claim.body);
  owner = { cookie: cookies(claim), csrf: claim.json().csrfToken }; householdId = claim.json().householdId;
  installationId = (await pool.query<{ id: string }>('SELECT id FROM installations')).rows[0]!.id;
  adult = await person('Synthetic Adult', 'adult', 'household_admin', 'adult@test.invalid');
  manager = await person('Synthetic Manager', 'adult', 'household_admin', 'manager@test.invalid');
  child = await person('Synthetic Child', 'child', 'limited', 'child@test.invalid');
  managerPersonId = (await pool.query<{ id: string }>(`SELECT id FROM persons WHERE display_name='Synthetic Manager'`)).rows[0]!.id;
});
after(async () => { await app.close(); await pool.end(); await rm(keyDirectory, { recursive: true, force: true }); });

test('Microsoft sign-in is offered only when the registration has a client secret', async () => {
  assert.deepEqual((await call(undefined, 'GET', '/api/v1/auth/microsoft')).json(), { available: false });
  const refused = await call(undefined, 'POST', '/api/v1/auth/microsoft/start', {});
  assert.equal(refused.statusCode, 409);
  const configured = await call(owner, 'PUT', `/api/v1/installations/${installationId}/calendar-providers/microsoft`, { expectedRevision: 0, status: 'active', clientId: 'synthetic-client', clientSecret: 'synthetic-value', tenant: 'common' });
  assert.equal(configured.statusCode, 200, configured.body);
  assert.equal(configured.json().providers.microsoft.loginRedirectUri, `${origin}/api/v1/auth/microsoft/callback`);
  assert.deepEqual((await call(undefined, 'GET', '/api/v1/auth/microsoft')).json(), { available: true });

  const readiness = async () => (await call(owner, 'GET', `/api/v1/households/${householdId}/calendar-connections/readiness`)).json().providers.microsoft;
  assert.equal((await readiness()).webAvailable, true); assert.equal((await readiness()).deviceCodeAvailable, false);
  const provider = `/api/v1/installations/${installationId}/calendar-providers/microsoft`;
  await call(owner, 'PUT', provider, { expectedRevision: 1, status: 'active', clientId: 'synthetic-client', tenant: 'common', clearClientSecret: true });
  assert.equal((await readiness()).webAvailable, false); assert.equal((await readiness()).deviceCodeAvailable, true, 'without a secret the household is offered a device code');
  assert.deepEqual((await call(undefined, 'GET', '/api/v1/auth/microsoft')).json(), { available: false });
  const restored = await call(owner, 'PUT', provider, { expectedRevision: 2, status: 'active', clientId: 'synthetic-client', clientSecret: 'synthetic-value', tenant: 'common' });
  assert.equal(restored.statusCode, 200, restored.body);
});

test('an unknown Microsoft identity is refused, also when its address matches an account', async () => {
  const known = identity;
  identity = { ...(known as MicrosoftIdentity), label: 'owner@test.invalid' };
  const refused = await complete(await microsoft());
  assert.equal(refused.statusCode, 401); assert.equal(reasonOf(refused), 'microsoft_identity_not_linked');
  assert.equal(cookies(refused).includes('samvev_session='), false);
  assert.equal((await pool.query('SELECT 1 FROM accounts')).rowCount, 4, 'no account is created');
  const rejected = await audits('auth.microsoft_login_rejected');
  assert.deepEqual(rejected.map((row) => row.metadata), [{ reason: 'microsoft_identity_not_linked' }]);
  identity = known;
});

test('linking needs the password, the same browser and the same session', async () => {
  assert.equal((await call(undefined, 'POST', '/api/v1/me/microsoft/link', { currentPassword: password })).statusCode, 401);
  const wrong = await call(owner, 'POST', '/api/v1/me/microsoft/link', { currentPassword: 'not-the-password' });
  assert.equal(wrong.statusCode, 403); assert.equal(reasonOf(wrong), 'current_password_invalid');
  assert.equal((await call({ ...owner, csrf: 'forged' }, 'POST', '/api/v1/me/microsoft/link', { currentPassword: password })).statusCode, 403);

  const stolen = await microsoft(owner);
  assert.equal(reasonOf(await complete({ ...stolen, browser: 'samvev_microsoft_login=another-browser' }, owner)), 'microsoft_login_state_invalid');
  assert.equal(reasonOf(await complete(stolen, adult)), 'microsoft_login_state_invalid');
  assert.equal(reasonOf(await complete(stolen, owner)), 'microsoft_login_state_invalid', 'a misused attempt is spent');
  assert.equal((await complete(await microsoft(owner))).statusCode, 401, 'a link attempt never signs anyone in');

  const attempt = await microsoft(owner);
  assert.match(String((await app.inject({ method: 'GET', url: attempt.callbackUrl })).headers.location), /microsoft=expired$/, 'state works once');
  assert.deepEqual((await complete(attempt, owner)).json(), { status: 'linked' });
  const status = (await call(owner, 'GET', '/api/v1/me/microsoft')).json();
  assert.equal(status.linked, true); assert.equal(status.accountLabel, 'owner@microsoft.test.invalid');
  assert.equal(reasonOf(await call(owner, 'POST', '/api/v1/me/microsoft/link', { currentPassword: password })), 'microsoft_already_linked');
  assert.equal(reasonOf(await complete(await microsoft(adult), adult)), 'microsoft_identity_in_use');
  assert.equal((await audits('auth.microsoft_linked')).length, 1);
});

test('a linked identity signs in to its own account and nothing else does', async () => {
  const linked = identity as MicrosoftIdentity;
  const attempt = await microsoft(), signedIn = await complete(attempt);
  assert.equal(signedIn.statusCode, 200, signedIn.body); assert.equal(signedIn.json().status, 'signed_in');
  const me = await call({ cookie: cookies(signedIn), csrf: signedIn.json().csrfToken }, 'GET', '/api/v1/me');
  assert.equal(me.json().account.email, 'owner@test.invalid');
  assert.equal(reasonOf(await complete(attempt)), 'microsoft_login_state_invalid', 'an attempt cannot be replayed');

  identity = { ...linked, tenantId: '22222222-2222-4222-8222-222222222222' };
  assert.equal(reasonOf(await complete(await microsoft())), 'microsoft_identity_not_linked', 'the same object id in another tenant is another person');
  identity = new DomainError('UNAUTHENTICATED', 401, { reason: 'microsoft_login_failed' });
  assert.equal((await complete(await microsoft())).statusCode, 401);
  identity = linked;

  const expired = await microsoft();
  await pool.query('UPDATE microsoft_login_attempts SET expires_at=clock_timestamp() WHERE consumed_at IS NULL');
  assert.equal(reasonOf(await complete(expired)), 'microsoft_login_state_invalid');
  const denied = await call(undefined, 'POST', '/api/v1/auth/microsoft/start', {}), state = new URL(denied.json().authorizationUrl).searchParams.get('state')!;
  assert.match(String((await app.inject({ method: 'GET', url: `/api/v1/auth/microsoft/callback?state=${encodeURIComponent(state)}&error=access_denied` })).headers.location), /microsoft=denied$/);

  await pool.query(`UPDATE accounts SET disabled_at=clock_timestamp() WHERE email_normalized='owner@test.invalid'`);
  assert.equal((await complete(await microsoft())).statusCode, 401, 'a disabled account stays closed');
  await pool.query(`UPDATE accounts SET disabled_at=NULL WHERE email_normalized='owner@test.invalid'`);
});

test('unlinking stops Microsoft sign-in and keeps password sign-in', async () => {
  assert.equal((await call({ ...owner, csrf: 'forged' }, 'DELETE', '/api/v1/me/microsoft')).statusCode, 403);
  assert.equal((await call(owner, 'DELETE', '/api/v1/me/microsoft')).statusCode, 204);
  assert.equal((await call(owner, 'DELETE', '/api/v1/me/microsoft')).statusCode, 204);
  assert.equal((await audits('auth.microsoft_unlinked')).length, 1);
  assert.equal(reasonOf(await complete(await microsoft())), 'microsoft_identity_not_linked');
  owner = await login('owner@test.invalid');
});

test('sign-in attempts are rate limited and leave no secrets behind', async () => {
  const stored = JSON.stringify((await pool.query('SELECT * FROM microsoft_login_attempts')).rows) + JSON.stringify((await pool.query('SELECT * FROM audit_events')).rows);
  assert.equal(stored.includes('synthetic-code'), false);
  assert.equal((await pool.query('SELECT 1 FROM microsoft_login_attempts WHERE consumed_at IS NOT NULL AND (secret_ciphertext IS NOT NULL OR code_ciphertext IS NOT NULL)')).rowCount, 0);
  let status = 200;
  for (let attempt = 0; attempt < 31 && status === 200; attempt++) status = (await call(undefined, 'POST', '/api/v1/auth/microsoft/start', {})).statusCode;
  assert.equal(status, 429);
  await pool.query('DELETE FROM rate_limits');
});

// Calendar writing. The adult owns the connection; the manager may share in it.
let connectionId: string, sourceId: string, readOnlySourceId: string, itemId: string;
const connections = () => `/api/v1/households/${householdId}/calendar-connections`;
const events = () => `/api/v1/households/${householdId}/calendar-events`;
const draft = (title: string) => ({ title, start: `${day}T10:00:00.000Z`, end: `${day}T11:00:00.000Z`, allDay: false, location: null });
const row = async () => (await call(adult, 'GET', connections())).json().connections.find((item: any) => item.id === connectionId);
const source = async (id = sourceId) => (await row()).sources.find((item: any) => item.id === id);
const setWriting = async (session: Session, enabled: boolean, allowMembers = false, id = sourceId) => call(session, 'PATCH', `${connections()}/${connectionId}/sources/${id}/write-access`, { expectedRevision: (await source(id)).revision, enabled, allowMembers });
async function consent(access?: 'write', deny = false) {
  const started = await call(adult, 'POST', `${connections()}/${connectionId}/oauth/start`, access ? { access } : undefined);
  assert.equal(started.statusCode, 200, started.body);
  const url = new URL(started.json().authorizationUrl), state = encodeURIComponent(url.searchParams.get('state')!);
  const callback = await app.inject({ method: 'GET', url: `/api/v1/calendar/oauth/microsoft/callback?state=${state}&${deny ? 'error=access_denied' : 'code=synthetic-code'}` });
  const scope = url.searchParams.get('scope')!.split(' ');
  if (deny) assert.equal(callback.headers.location, `${origin}/integrations?calendar=consent_denied&provider=microsoft`);
  if (deny) return { scope, completed: undefined };
  return { scope, completed: await call(adult, 'POST', `${connections()}/oauth/microsoft/complete`, { completionToken: decodeURIComponent(String(callback.headers.location).split('#calendar-oauth=')[1]!) }) };
}

test('a new connection is read-only and writing needs a separate consent', async () => {
  store.set('event-1', { ...draft('Synthetic practice'), version: 1 });
  const created = await call(adult, 'POST', connections(), { provider: 'microsoft', name: 'Synthetic Outlook', bridgeKind: 'direct' });
  assert.equal(created.statusCode, 201, created.body); connectionId = created.json().connection.id;
  const { scope, completed } = await consent();
  assert.equal(scope.includes('Calendars.Read'), true); assert.equal(scope.includes('Calendars.ReadWrite'), false);
  assert.equal(completed!.statusCode, 200, completed!.body);
  const sources = (await row()).sources;
  sourceId = sources.find((item: any) => item.externalId === 'calendar-a').id; readOnlySourceId = sources.find((item: any) => item.externalId === 'calendar-b').id;
  for (const id of [sourceId, readOnlySourceId]) {
    const enabled = await call(adult, 'PATCH', `${connections()}/${connectionId}/sources/${id}`, { expectedRevision: (await source(id)).revision, enabled: true, appliesTo: { household: true, personIds: [] }, visibility: { household: true, personIds: [], displayIds: [] } });
    assert.equal(enabled.statusCode, 200, enabled.body);
  }
  await calendarService().syncConnection(connectionId);
  itemId = (await pool.query<{ integration_item_id: string }>(`SELECT integration_item_id FROM calendar_occurrences WHERE source_id=$1 AND status='active'`, [sourceId])).rows[0]!.integration_item_id;
  assert.deepEqual((await source()).writeAccess, { enabled: false, allowMembers: false, consented: false, calendarEditable: true });
  assert.equal(reasonOf(await setWriting(adult, true)), 'calendar_write_consent_required');
  const refused = await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Refused') });
  assert.equal(refused.statusCode, 403); assert.equal(reasonOf(refused), 'calendar_write_not_allowed');
});

test('a cancelled, declined, incomplete or abandoned write consent keeps reading connected', async () => {
  const cancelled = await consent('write', true);
  assert.equal(cancelled.scope.includes('Calendars.ReadWrite'), true); assert.equal(cancelled.scope.includes('Calendars.Read'), true);
  assert.equal((await row()).state, 'connected');

  const device = await call(adult, 'POST', `${connections()}/${connectionId}/oauth/device/start`, { access: 'write' });
  assert.equal(device.statusCode, 200, device.body); assert.equal(requestedAccess, 'write'); assert.equal((await row()).state, 'awaiting_consent');
  await pool.query('UPDATE calendar_oauth_sessions SET next_poll_at=clock_timestamp() WHERE connection_id=$1 AND consumed_at IS NULL', [connectionId]);
  const polled = await call(adult, 'POST', `${connections()}/${connectionId}/oauth/device/poll`, { deviceFlowToken: device.json().deviceFlowToken });
  assert.equal(polled.json().status, 'declined', polled.body); assert.equal((await row()).state, 'connected');

  const incomplete = await consent('write');
  assert.equal(reasonOf(incomplete.completed!), 'calendar_write_consent_required'); assert.equal((await row()).state, 'connected');

  await call(adult, 'POST', `${connections()}/${connectionId}/oauth/start`, { access: 'write' });
  await pool.query('UPDATE calendar_oauth_sessions SET expires_at=clock_timestamp() WHERE connection_id=$1 AND consumed_at IS NULL', [connectionId]);
  await runCalendarSyncBatch(calendarService());
  assert.equal((await row()).state, 'connected');
  assert.equal((await source()).freshness, 'current', 'the snapshot still refreshes with the earlier consent');
});

test('only the connection owner turns writing on, one calendar at a time', async () => {
  grantedScopes = [...readScopes, 'Calendars.ReadWrite'];
  assert.equal((await consent('write')).completed!.statusCode, 200);
  assert.equal((await source()).writeAccess.enabled, false, 'consent alone turns nothing on');
  for (const session of [owner, manager, child]) assert.ok([403, 404].includes((await setWriting(session, true)).statusCode));
  assert.equal(reasonOf(await setWriting(adult, true, false, readOnlySourceId)), 'calendar_write_source_read_only');
  assert.equal((await setWriting(adult, true)).statusCode, 200);
  assert.deepEqual((await source()).writeAccess, { enabled: true, allowMembers: false, consented: true, calendarEditable: true });
  assert.equal((await source(readOnlySourceId)).writeAccess.enabled, false);
});

test('the owner creates, changes and deletes events, and the snapshot follows', async () => {
  const created = await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Private synthetic title') });
  assert.equal(created.statusCode, 201, created.body); assert.deepEqual(created.json(), { saved: true, snapshotUpdated: true });
  const read = await call(adult, 'GET', `${events()}/${itemId}`);
  assert.equal(read.statusCode, 200, read.body); assert.equal(read.json().event.title, 'Synthetic practice'); assert.equal('id' in read.json().event, false);
  const etag = read.json().event.etag;
  assert.equal((await call(adult, 'PATCH', `${events()}/${itemId}`, { etag, event: draft('Moved practice') })).statusCode, 200);
  assert.equal((await pool.query(`SELECT 1 FROM integration_items WHERE title='Moved practice'`)).rowCount, 1);

  const stale = await call(adult, 'PATCH', `${events()}/${itemId}`, { etag, event: draft('Lost update') });
  assert.equal(stale.statusCode, 409); assert.equal(reasonOf(stale), 'calendar_event_conflict'); assert.equal(store.get('event-1')!.title, 'Moved practice');
  assert.equal((await audits('calendar.event_write_failed')).at(-1)!.metadata.reason, 'calendar_event_conflict');

  failList = true;
  const unsynced = await call(adult, 'PATCH', `${events()}/${itemId}`, { etag: versionOf(store.get('event-1')!), event: draft('Saved while reading failed') });
  failList = false;
  assert.deepEqual(unsynced.json(), { saved: true, snapshotUpdated: false });
  const invalid = await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: { ...draft('Backwards'), end: `${day}T09:00:00.000Z` } });
  assert.equal(invalid.statusCode, 400);

  const audit = JSON.stringify([...await audits('calendar.event_created'), ...await audits('calendar.event_updated')]);
  assert.equal(audit.includes('Private synthetic title'), false); assert.equal(audit.includes('never-log'), false);
});

test('other adults need both the owner’s permission and household management', async () => {
  const create = (session: Session) => call(session, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Shared change') });
  const listed = async (session: Session) => (await call(session, 'GET', `/api/v1/households/${householdId}/writable-calendars`)).json().calendars;
  assert.deepEqual(await listed(adult), [{ sourceId, name: 'Synthetic family', owned: true }]);
  assert.deepEqual(await listed(manager), []);
  assert.equal((await create(manager)).statusCode, 403);
  assert.equal((await call(manager, 'GET', `${events()}/${itemId}`)).statusCode, 403);

  assert.equal((await setWriting(adult, true, true)).statusCode, 200);
  assert.deepEqual(await listed(manager), [{ sourceId, name: 'Synthetic family', owned: false }]);
  assert.equal((await create(manager)).statusCode, 201);

  const narrow = async (personIds: string[]) => call(adult, 'PATCH', `${connections()}/${connectionId}/sources/${sourceId}`, { expectedRevision: (await source()).revision, enabled: true, appliesTo: { household: true, personIds: [] }, visibility: { household: false, personIds, displayIds: [] } });
  const adultPersonId = (await pool.query<{ id: string }>(`SELECT id FROM persons WHERE display_name='Synthetic Adult'`)).rows[0]!.id;
  assert.equal((await narrow([adultPersonId])).statusCode, 200);
  assert.equal((await create(manager)).statusCode, 403, 'a calendar that cannot be read cannot be written');
  assert.equal((await narrow([adultPersonId, managerPersonId])).statusCode, 200);
  assert.equal((await create(manager)).statusCode, 201);
  await pool.query(`UPDATE memberships SET capabilities=capabilities-'household.manage' WHERE person_id=$1`, [managerPersonId]);
  assert.equal((await create(manager)).statusCode, 403);
  await pool.query(`UPDATE memberships SET capabilities=capabilities||'["household.manage"]'::jsonb WHERE person_id=$1`, [managerPersonId]);
});

test('children and displays can never write, whatever their stored capabilities say', async () => {
  const before = writes.length, body = { sourceId, requestId: crypto.randomUUID(), event: draft('Must not be saved') };
  await pool.query(`UPDATE memberships SET capabilities=capabilities||'["household.manage","household.view"]'::jsonb WHERE person_id=(SELECT id FROM persons WHERE display_name='Synthetic Child')`);
  const etag = versionOf(store.get('event-1')!);
  for (const response of [await call(child, 'POST', events(), body), await call(child, 'GET', `${events()}/${itemId}`), await call(child, 'PATCH', `${events()}/${itemId}`, { etag, event: draft('x') }), await call(child, 'DELETE', `${events()}/${itemId}`, { etag }), await call(child, 'GET', `/api/v1/households/${householdId}/writable-calendars`)]) assert.ok([403, 404].includes(response.statusCode), response.body);

  const token = 'synthetic-display-token';
  await pool.query(`INSERT INTO displays(household_id,name,credential_hash) VALUES($1,'Synthetic wall',$2)`, [householdId, tokenHash(token)]);
  displayCookie = `samvev_display=${token}`;
  for (const [method, url] of [['POST', events()], ['PATCH', `${events()}/${itemId}`], ['DELETE', `${events()}/${itemId}`], ['GET', `${events()}/${itemId}`], ['GET', `/api/v1/households/${householdId}/writable-calendars`]] as const) {
    assert.equal((await call({ cookie: displayCookie, csrf: 'none' }, method, url, method === 'GET' ? undefined : body)).statusCode, 401);
  }
  assert.equal(writes.length, before);
});

test('missing provider permission and a revoked token stop writing with a clear reason', async () => {
  failProvider = new DomainError('CONFLICT', 409, { reason: 'calendar_write_provider_denied' });
  assert.equal(reasonOf(await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Denied') })), 'calendar_write_provider_denied');
  assert.equal((await row()).state, 'connected', 'a denied write does not break reading');

  const stored = (await pool.query<{ owner_account_id: string }>('SELECT owner_account_id FROM calendar_connections WHERE id=$1', [connectionId])).rows[0]!;
  const aad = `${householdId}:calendar:${connectionId}:account:${stored.owner_account_id}`;
  const credential = JSON.parse(await vault().decrypt(aad, (await pool.query('SELECT credential_ciphertext FROM calendar_connections WHERE id=$1', [connectionId])).rows[0].credential_ciphertext));
  await pool.query('UPDATE calendar_connections SET credential_ciphertext=$2 WHERE id=$1', [connectionId, await vault().encrypt(aad, JSON.stringify({ ...credential, expiresAt: new Date(0).toISOString() }))]);
  failProvider = new DomainError('CONFLICT', 409, { reason: 'calendar_reauthorization_required' });
  assert.equal(reasonOf(await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Revoked') })), 'calendar_reauthorization_required');
  failProvider = undefined;
  assert.equal(refreshedScopes!.includes('Calendars.ReadWrite'), true); assert.equal((await row()).state, 'expired');
  assert.equal((await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Still revoked') })).statusCode, 403);

  const reconnected = await consent();
  assert.equal(reconnected.scope.includes('Calendars.ReadWrite'), true, 'reconnecting keeps the earlier access');
  assert.equal(reconnected.completed!.statusCode, 200, reconnected.completed!.body);
});

test('turning writing off and losing write consent both stop writing', async () => {
  assert.equal((await setWriting(adult, false, true)).statusCode, 200);
  assert.deepEqual((await source()).writeAccess, { enabled: false, allowMembers: false, consented: true, calendarEditable: true });
  assert.equal((await call(adult, 'POST', events(), { sourceId, requestId: crypto.randomUUID(), event: draft('Off') })).statusCode, 403);
  assert.equal((await setWriting(adult, true)).statusCode, 200);
  const etag = versionOf(store.get('event-1')!), current = (await pool.query<{ integration_item_id: string }>(`SELECT integration_item_id FROM calendar_occurrences WHERE source_id=$1 AND provider_event_id='event-1' AND status='active'`, [sourceId])).rows[0]!.integration_item_id;
  const deleted = await call(adult, 'DELETE', `${events()}/${current}`, { etag });
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.equal(store.has('event-1'), false);
  assert.equal((await audits('calendar.event_deleted')).length, 1);

  await call(adult, 'PATCH', `${connections()}/${connectionId}/sources/${sourceId}`, { expectedRevision: (await source()).revision, enabled: false, appliesTo: { household: true, personIds: [] }, visibility: { household: true, personIds: [], displayIds: [] } });
  assert.equal((await source()).writeAccess.enabled, false, 'hiding a calendar also turns off writing');
  await pool.query('UPDATE calendar_sources SET enabled=true,write_enabled=true WHERE id=$1', [sourceId]);
  grantedScopes = readScopes;
  assert.equal((await consent()).completed!.statusCode, 200);
  assert.deepEqual((await source()).writeAccess, { enabled: false, allowMembers: false, consented: false, calendarEditable: true });
});
