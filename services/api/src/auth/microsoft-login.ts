import { createHash, randomUUID } from 'node:crypto';
import { DomainError, opaqueToken, tokenHash } from '@samvev/core';
import { AiCredentialVault } from '../ai/credential-vault.ts';
import { createOAuthAttempt } from '../ai/oauth-primitives.ts';
import { CalendarProviderConfigurationService, microsoftLoginCallbackUri, type ProviderRuntimeConfig } from '../calendar/provider-config.ts';
import { pool, transaction, type DbClient } from '../db.ts';
import { DefaultMicrosoftLoginTransport, microsoftLoginUrl, type MicrosoftIdentity, type MicrosoftLoginTransport } from './microsoft-identity.ts';

export const MICROSOFT_LOGIN_SECONDS = 600;
export interface SignedInSession { accountId: string; sessionId: string; installationId: string }
type Attempt = {
  id: string; purpose: 'login' | 'link'; installation_id: string; account_id: string | null; session_id: string | null;
  secret_ciphertext: string; code_ciphertext: string; redirect_uri: string; provider_config_revision: number;
};

const attemptAad = (id: string) => `microsoft-login:${id}`;
const stateInvalid = () => new DomainError('CONFLICT', 409, { reason: 'microsoft_login_state_invalid' });
const identityHash = (identity: MicrosoftIdentity) => createHash('sha256').update(`microsoft\n${identity.tenantId}\n${identity.objectId}`).digest('hex');

/**
 * Connects a Microsoft identity to an account that already exists. An unknown
 * identity is always refused; nothing here creates an account or matches on email.
 * Microsoft tokens are used once to validate the identity and are never stored.
 */
export class MicrosoftLoginService {
  constructor(
    private readonly vault: AiCredentialVault,
    private readonly transport: MicrosoftLoginTransport = new DefaultMicrosoftLoginTransport(),
    private readonly providers = new CalendarProviderConfigurationService(vault)
  ) {}

  async available(): Promise<boolean> {
    const installationId = await this.installationId();
    if (!installationId) return false;
    try { await this.runtime(installationId); return true; } catch { return false; }
  }

  async status(session: SignedInSession) {
    const row = (await pool.query<{ account_label: string | null; linked_at: Date }>('SELECT account_label,linked_at FROM account_microsoft_identities WHERE account_id=$1', [session.accountId])).rows[0];
    return { available: await this.available(), linked: Boolean(row), accountLabel: row?.account_label ?? null, linkedAt: row?.linked_at.toISOString() ?? null };
  }

  /** Pass a session only after its password was confirmed; it makes this a link attempt. */
  async start(publicOrigin: string, session?: SignedInSession): Promise<{ authorizationUrl: string; browserToken: string }> {
    const installationId = session?.installationId ?? await this.installationId();
    if (!installationId) throw new DomainError('CONFLICT', 409, { reason: 'microsoft_login_unavailable' });
    const runtime = await this.runtime(installationId), redirectUri = microsoftLoginCallbackUri(publicOrigin);
    if (session && (await pool.query('SELECT 1 FROM account_microsoft_identities WHERE account_id=$1', [session.accountId])).rowCount) throw new DomainError('CONFLICT', 409, { reason: 'microsoft_already_linked' });
    const id = randomUUID(), attempt = createOAuthAttempt(), browserToken = opaqueToken();
    const secret = await this.vault.encrypt(attemptAad(id), JSON.stringify({ verifier: attempt.verifier, nonce: attempt.nonce }));
    await pool.query(`DELETE FROM microsoft_login_attempts WHERE expires_at<clock_timestamp()-interval '1 day'`);
    await pool.query(`INSERT INTO microsoft_login_attempts(id,purpose,installation_id,account_id,session_id,state_hash,browser_hash,secret_ciphertext,redirect_uri,provider_config_revision,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()+make_interval(secs=>$11))`,
    [id, session ? 'link' : 'login', installationId, session?.accountId ?? null, session?.sessionId ?? null, tokenHash(attempt.state), tokenHash(browserToken), secret, redirectUri, runtime.revision, MICROSOFT_LOGIN_SECONDS]);
    return { authorizationUrl: microsoftLoginUrl(runtime, { redirectUri, state: attempt.state, nonce: attempt.nonce, challenge: attempt.challenge }), browserToken };
  }

  /** The cross-site return only parks the code. The same browser must complete it from our own origin. */
  async stageCallback(state: string, code?: string): Promise<{ completionToken: string } | { denied: true }> {
    return transaction(async (client) => {
      const found = (await client.query<{ id: string }>(`SELECT id FROM microsoft_login_attempts WHERE state_hash=$1 AND callback_received_at IS NULL AND consumed_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`, [tokenHash(state)])).rows[0];
      if (!found) throw stateInvalid();
      if (!code) {
        await client.query('UPDATE microsoft_login_attempts SET callback_received_at=clock_timestamp(),consumed_at=clock_timestamp(),secret_ciphertext=NULL WHERE id=$1', [found.id]);
        return { denied: true as const };
      }
      const completionToken = opaqueToken();
      await client.query('UPDATE microsoft_login_attempts SET callback_received_at=clock_timestamp(),completion_hash=$2,code_ciphertext=$3 WHERE id=$1', [found.id, tokenHash(completionToken), await this.vault.encrypt(attemptAad(found.id), code)]);
      return { completionToken };
    });
  }

  async complete<T>(completionToken: string, browserToken: string | undefined, authenticate: () => Promise<SignedInSession>, createSession: (client: DbClient, accountId: string) => Promise<T>): Promise<{ status: 'signed_in'; session: T } | { status: 'linked' }> {
    const attempt = await this.consume(completionToken, browserToken);
    const session = attempt.purpose === 'link' ? await authenticate() : undefined;
    if (session && (session.accountId !== attempt.account_id || session.sessionId !== attempt.session_id)) throw stateInvalid();
    const runtime = await this.runtime(attempt.installation_id);
    if (runtime.revision !== attempt.provider_config_revision) throw stateInvalid();
    const aad = attemptAad(attempt.id), secret = JSON.parse(await this.vault.decrypt(aad, attempt.secret_ciphertext)) as { verifier: string; nonce: string };
    let identity: MicrosoftIdentity;
    try {
      identity = await this.transport.exchange({ code: await this.vault.decrypt(aad, attempt.code_ciphertext), verifier: secret.verifier, nonce: secret.nonce, redirectUri: attempt.redirect_uri, config: runtime });
    } catch (error) {
      if (!session) await this.auditRejected(attempt.installation_id, error instanceof DomainError ? String(error.details?.reason ?? error.code) : 'microsoft_login_failed');
      throw error;
    }
    if (session) { await this.link(session, identity); return { status: 'linked' }; }
    return { status: 'signed_in', session: await this.signIn(attempt.installation_id, identity, createSession) };
  }

  async unlink(session: SignedInSession): Promise<void> {
    await transaction(async (client) => {
      await this.lockSession(client, session);
      const removed = await client.query('DELETE FROM account_microsoft_identities WHERE account_id=$1 RETURNING id', [session.accountId]);
      if (!removed.rowCount) return;
      await client.query('DELETE FROM microsoft_login_attempts WHERE account_id=$1', [session.accountId]);
      await this.audit(client, session.installationId, session.accountId, 'auth.microsoft_unlinked');
    });
  }

  private async consume(completionToken: string, browserToken: string | undefined): Promise<Attempt> {
    if (!browserToken) throw stateInvalid();
    return transaction(async (client) => {
      const row = (await client.query<Attempt>(`SELECT * FROM microsoft_login_attempts WHERE completion_hash=$1 AND browser_hash=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE`, [tokenHash(completionToken), tokenHash(browserToken)])).rows[0];
      if (!row) throw stateInvalid();
      await client.query('UPDATE microsoft_login_attempts SET consumed_at=clock_timestamp(),completion_hash=NULL,code_ciphertext=NULL,secret_ciphertext=NULL WHERE id=$1', [row.id]);
      return row;
    });
  }

  private async signIn<T>(installationId: string, identity: MicrosoftIdentity, createSession: (client: DbClient, accountId: string) => Promise<T>): Promise<T> {
    const signedIn = await transaction(async (client) => {
      const account = (await client.query<{ account_id: string }>(`SELECT identity.account_id FROM account_microsoft_identities identity JOIN accounts account ON account.id=identity.account_id
        WHERE identity.identity_hash=$1 AND account.installation_id=$2 AND account.disabled_at IS NULL FOR UPDATE OF identity,account`, [identityHash(identity), installationId])).rows[0];
      if (!account) return null;
      await client.query('UPDATE account_microsoft_identities SET last_used_at=clock_timestamp() WHERE account_id=$1', [account.account_id]);
      await this.audit(client, installationId, account.account_id, 'auth.microsoft_login');
      return { session: await createSession(client, account.account_id) };
    });
    if (signedIn) return signedIn.session;
    await this.auditRejected(installationId, 'microsoft_identity_not_linked');
    throw new DomainError('UNAUTHENTICATED', 401, { reason: 'microsoft_identity_not_linked' });
  }

  private async link(session: SignedInSession, identity: MicrosoftIdentity): Promise<void> {
    const reason = await transaction(async (client) => {
      await this.lockSession(client, session);
      const inserted = await client.query('INSERT INTO account_microsoft_identities(account_id,identity_hash,account_label) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [session.accountId, identityHash(identity), identity.label]);
      if (inserted.rowCount) { await this.audit(client, session.installationId, session.accountId, 'auth.microsoft_linked'); return null; }
      return (await client.query('SELECT 1 FROM account_microsoft_identities WHERE account_id=$1', [session.accountId])).rowCount ? 'microsoft_already_linked' : 'microsoft_identity_in_use';
    });
    if (reason) throw new DomainError('CONFLICT', 409, { reason });
  }

  private async lockSession(client: DbClient, session: SignedInSession): Promise<void> {
    const live = await client.query(`SELECT 1 FROM sessions session JOIN accounts account ON account.id=session.account_id WHERE session.id=$1 AND session.account_id=$2 AND session.revoked_at IS NULL AND session.expires_at>clock_timestamp() AND account.disabled_at IS NULL FOR UPDATE OF session,account`, [session.sessionId, session.accountId]);
    if (!live.rowCount) throw new DomainError('UNAUTHENTICATED', 401);
  }

  private async runtime(installationId: string): Promise<ProviderRuntimeConfig> {
    const runtime = await this.providers.resolve(installationId, 'microsoft');
    if (!runtime.clientSecret) throw new DomainError('CONFLICT', 409, { reason: 'microsoft_login_unavailable' });
    return runtime;
  }

  private async installationId(): Promise<string | undefined> { return (await pool.query<{ id: string }>('SELECT id FROM installations WHERE singleton=true')).rows[0]?.id; }

  private async audit(client: DbClient, installationId: string, accountId: string, action: string): Promise<void> {
    await client.query(`INSERT INTO audit_events(installation_id,actor_type,actor_id,action,subject_type,subject_id) VALUES($1,'account',$2,$3,'account',$2)`, [installationId, accountId, action]);
  }

  private async auditRejected(installationId: string, reason: string): Promise<void> {
    await pool.query(`INSERT INTO audit_events(installation_id,actor_type,action,subject_type,metadata) VALUES($1,'anonymous','auth.microsoft_login_rejected','account',$2)`, [installationId, JSON.stringify({ reason })]);
  }
}
