import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import test, { afterEach } from 'node:test';
import type { ProviderRuntimeConfig } from '../calendar/provider-config.ts';
import { DefaultMicrosoftLoginTransport, microsoftLoginUrl } from './microsoft-identity.ts';

const tenantId = '11111111-1111-4111-8111-111111111111', otherTenant = '22222222-2222-4222-8222-222222222222', personalTenant = '9188040d-6c67-4c5b-b112-36a304b66dad';
const objectId = '33333333-3333-4333-8333-333333333333';
const config = { clientId: 'synthetic-client', clientSecret: 'synthetic-value', tenant: 'common', revision: 1 } as ProviderRuntimeConfig;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 }), strangerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function idToken(claims: Record<string, unknown> = {}, key: KeyObject = keys.privateKey) {
  const now = Math.floor(Date.now() / 1000), tid = claims.tid ?? tenantId;
  const body = `${encoded({ alg: 'RS256', kid: 'synthetic', typ: 'JWT' })}.${encoded({ iss: `https://login.microsoftonline.com/${tid}/v2.0`, aud: 'synthetic-client', sub: 'synthetic-sub', tid, oid: objectId, nonce: 'synthetic-nonce', iat: now, exp: now + 600, preferred_username: 'person@test.invalid', ...claims })}`;
  return `${body}.${sign('sha256', Buffer.from(body), key).toString('base64url')}`;
}
async function exchange(token: string | undefined, runtime = config) {
  const bodies: URLSearchParams[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/keys')) return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'RS256', use: 'sig' }] });
    bodies.push(new URLSearchParams(String(init?.body)));
    return token ? Response.json({ token_type: 'Bearer', access_token: 'synthetic-access', expires_in: 3600, id_token: token }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
  }) as typeof fetch;
  const identity = await new DefaultMicrosoftLoginTransport().exchange({ code: 'synthetic-code', verifier: 'v'.repeat(43), nonce: 'synthetic-nonce', redirectUri: 'https://samvev.test.invalid/api/v1/auth/microsoft/callback', config: runtime });
  return { identity, body: bodies[0]! };
}
const rejected = (token: string | undefined, runtime = config) => assert.rejects(exchange(token, runtime), (error: any) => error.details?.reason === 'microsoft_login_failed');

test('the authorization request uses PKCE and asks only for identity', () => {
  const url = new URL(microsoftLoginUrl(config, { redirectUri: 'https://samvev.test.invalid/cb', state: 's', nonce: 'n', challenge: 'c' }));
  assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(url.searchParams.get('scope'), 'openid profile');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('a valid token from any tenant yields its stable tenant and object id', async () => {
  const { identity, body } = await exchange(idToken());
  assert.deepEqual(identity, { tenantId, objectId, label: 'person@test.invalid' });
  assert.equal(body.get('code_verifier'), 'v'.repeat(43));
  assert.equal((await exchange(idToken({ tid: personalTenant }))).identity.tenantId, personalTenant);
});

test('forged, replayed, expired and misdirected tokens are rejected', async () => {
  await rejected(idToken({}, strangerKeys.privateKey));
  await rejected(idToken({ nonce: 'another-attempt' }));
  await rejected(idToken({ aud: 'another-client' }));
  await rejected(idToken({ exp: Math.floor(Date.now() / 1000) - 600 }));
  await rejected(idToken({ iss: `https://login.microsoftonline.com/${otherTenant}/v2.0` }));
  await rejected(idToken({ iss: 'https://attacker.invalid/v2.0' }));
  await rejected(idToken({ tid: 'not-a-tenant' }));
  await rejected(idToken({ oid: undefined }));
  await rejected(undefined);
});

test('a registration limited to one tenant or account type rejects the others', async () => {
  const limited = (tenant: string) => ({ ...config, tenant });
  assert.equal((await exchange(idToken(), limited(tenantId))).identity.tenantId, tenantId);
  await rejected(idToken({ tid: otherTenant }), limited(tenantId));
  await rejected(idToken(), limited('consumers'));
  await rejected(idToken({ tid: personalTenant }), limited('organizations'));
});
