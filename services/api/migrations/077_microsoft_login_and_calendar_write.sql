-- Microsoft sign-in for existing accounts and opt-in writing to Microsoft calendars.
-- Additive. Reading, password sign-in and existing connections are unchanged.

-- One Microsoft identity per account. identity_hash is SHA-256 of tenant id and
-- object id from a validated ID token. Email is never used to match an account.
CREATE TABLE account_microsoft_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  identity_hash text NOT NULL UNIQUE CHECK (length(identity_hash)=64),
  account_label text CHECK (account_label IS NULL OR length(account_label)<=254),
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz
);

-- Short-lived attempts. A login attempt has no account. A link attempt is bound
-- to the account and session that confirmed its password.
CREATE TABLE microsoft_login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose text NOT NULL CHECK (purpose IN ('login','link')),
  installation_id uuid NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
  state_hash text NOT NULL UNIQUE CHECK (length(state_hash)=64),
  browser_hash text NOT NULL CHECK (length(browser_hash)=64),
  secret_ciphertext text,
  redirect_uri text NOT NULL CHECK (length(redirect_uri)<=2048),
  provider_config_revision integer NOT NULL CHECK (provider_config_revision>=0),
  completion_hash text UNIQUE CHECK (completion_hash IS NULL OR length(completion_hash)=64),
  code_ciphertext text,
  callback_received_at timestamptz,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((purpose='login' AND account_id IS NULL AND session_id IS NULL)
    OR (purpose='link' AND account_id IS NOT NULL AND session_id IS NOT NULL))
);
CREATE INDEX microsoft_login_attempts_expiry_idx ON microsoft_login_attempts(expires_at);

-- Writing is off by default and can only be switched on by the connection owner.
ALTER TABLE calendar_sources
  ADD COLUMN write_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN write_members boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT calendar_sources_write_members_check CHECK (write_enabled OR NOT write_members);

-- Provider id of the single event or of this one occurrence in a series.
ALTER TABLE calendar_occurrences
  ADD COLUMN provider_event_id text CHECK (provider_event_id IS NULL OR length(provider_event_id) BETWEEN 1 AND 2048);

-- restore_connection marks a permission upgrade on a working connection. When the
-- user cancels or abandons it, the connection continues with its earlier access.
ALTER TABLE calendar_oauth_sessions
  ADD COLUMN restore_connection boolean NOT NULL DEFAULT false;

-- Rollback: earlier code ignores these additive columns and tables. Connections
-- granted write access also hold Calendars.Read, so earlier code can keep reading.
