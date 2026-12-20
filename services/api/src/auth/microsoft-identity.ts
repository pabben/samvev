import * as oauth from 'oauth4webapi';
import { DomainError } from '@samvev/core';
import type { ProviderRuntimeConfig } from '../calendar/provider-config.ts';
import { boundedResponseText } from '../calendar/provider-http.ts';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const AUTHORITY = 'https://login.microsoftonline.com';
const RESPONSE_MAX_BYTES = 256 * 1024;

export interface MicrosoftIdentity { tenantId: string; objectId: string; label: string | null }
export interface MicrosoftIdentityExchange { code: string; verifier: string; nonce: string; redirectUri: string; config: ProviderRuntimeConfig }
export interface MicrosoftLoginTransport { exchange(input: MicrosoftIdentityExchange): Promise<MicrosoftIdentity> }

const failed = () => new DomainError('UNAUTHENTICATED', 401, { reason: 'microsoft_login_failed' });
const unavailable = () => new DomainError('MONITOR_SOURCE_UNAVAILABLE', 502, { reason: 'microsoft_login_unavailable' });

function tenantOf(config: ProviderRuntimeConfig): string { return (config.tenant ?? 'common').toLowerCase(); }

/** Sign-in asks only who the user is. Calendar consent is a separate request. */
export function microsoftLoginUrl(config: ProviderRuntimeConfig, input: { redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const url = new URL(`${AUTHORITY}/${encodeURIComponent(tenantOf(config))}/oauth2/v2.0/authorize`);
  for (const [key, value] of Object.entries({
    client_id: config.clientId, response_type: 'code', response_mode: 'query', redirect_uri: input.redirectUri, scope: 'openid profile',
    state: input.state, nonce: input.nonce, code_challenge: input.challenge, code_challenge_method: 'S256', prompt: 'select_account'
  })) url.searchParams.set(key, value);
  return url.toString();
}

function tenantAllowed(configured: string, tenantId: string): boolean {
  if (configured === 'consumers') return tenantId === PERSONAL_TENANT;
  if (configured === 'organizations') return tenantId !== PERSONAL_TENANT;
  return !GUID.test(configured) || configured === tenantId;
}

/**
 * The `common` authority issues tokens from the user's own tenant. Read the tenant
 * id only to select the one issuer the library must then require in the same token.
 */
function claimedTenant(body: string): string {
  try {
    const token = (JSON.parse(body) as { id_token: string }).id_token;
    const tenantId = (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { tid: string }).tid.toLowerCase();
    if (GUID.test(tenantId)) return tenantId;
  } catch { /* handled below */ }
  throw failed();
}

/**
 * Tenant and object id from an ID token received directly from Microsoft's token
 * endpoint over TLS. They are the same for every app, unlike `sub`. Sign-in does
 * not use this: it also verifies the signature and nonce.
 */
export function microsoftTokenIdentity(idToken: unknown, clientId: string): { tenantId: string; objectId: string } | null {
  if (typeof idToken !== 'string' || idToken.length > 32_000) return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    const tenantId = String(claims.tid ?? '').toLowerCase(), objectId = String(claims.oid ?? '').toLowerCase();
    if (!GUID.test(tenantId) || !GUID.test(objectId) || claims.aud !== clientId || claims.iss !== `${AUTHORITY}/${tenantId}/v2.0`) return null;
    return { tenantId, objectId };
  } catch { return null; }
}

async function boundedFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    const { text } = await boundedResponseText(response, RESPONSE_MAX_BYTES);
    const headers = new Headers(response.headers); headers.delete('content-length'); headers.delete('content-encoding');
    return new Response(text || null, { status: response.status, headers });
  } catch { throw unavailable(); }
}

export class DefaultMicrosoftLoginTransport implements MicrosoftLoginTransport {
  async exchange(input: MicrosoftIdentityExchange): Promise<MicrosoftIdentity> {
    const configured = tenantOf(input.config), authority = `${AUTHORITY}/${encodeURIComponent(configured)}`;
    const endpoints: oauth.AuthorizationServer = { issuer: AUTHORITY, token_endpoint: `${authority}/oauth2/v2.0/token`, jwks_uri: `${authority}/discovery/v2.0/keys` };
    const client: oauth.Client = { client_id: input.config.clientId, [oauth.clockTolerance]: 60 };
    const options = { [oauth.customFetch]: boundedFetch as never };
    try {
      const parameters = oauth.validateAuthResponse(endpoints, client, new URLSearchParams({ code: input.code }), oauth.expectNoState);
      const response = await oauth.authorizationCodeGrantRequest(endpoints, client, oauth.ClientSecretPost(input.config.clientSecret!), parameters, input.redirectUri, input.verifier, options);
      const server = response.ok ? { ...endpoints, issuer: `${AUTHORITY}/${claimedTenant(await response.clone().text())}/v2.0` } : endpoints;
      const tokens = await oauth.processAuthorizationCodeResponse(server, client, response, { expectedNonce: input.nonce, requireIdToken: true });
      await oauth.validateApplicationLevelSignature(server, response, options);
      const claims = oauth.getValidatedIdTokenClaims(tokens)!;
      const tenantId = String(claims.tid ?? '').toLowerCase(), objectId = String(claims.oid ?? '').toLowerCase();
      if (!GUID.test(tenantId) || !GUID.test(objectId) || !tenantAllowed(configured, tenantId)) throw failed();
      const label = typeof claims.preferred_username === 'string' ? claims.preferred_username.trim().slice(0, 254) : '';
      return { tenantId, objectId, label: label || null };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (error instanceof oauth.ResponseBodyError && ['invalid_client', 'unauthorized_client'].includes(error.error)) throw new DomainError('AI_CONFIGURATION_INVALID', 422, { reason: 'microsoft_login_configuration_invalid' });
      throw failed();
    }
  }
}
