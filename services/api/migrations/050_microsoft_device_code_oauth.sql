-- Persist restart-safe Microsoft public-client device authorization attempts.
-- Device codes remain encrypted in verifier_ciphertext. Browser-visible polling
-- uses only an independently generated opaque token stored as a SHA-256 hash.

ALTER TABLE calendar_oauth_sessions
  ADD COLUMN flow_kind text NOT NULL DEFAULT 'web'
    CHECK (flow_kind IN ('web','device_code')),
  ADD COLUMN poll_interval_seconds integer
    CHECK (poll_interval_seconds IS NULL OR poll_interval_seconds BETWEEN 1 AND 300),
  ADD COLUMN next_poll_at timestamptz;

ALTER TABLE calendar_oauth_sessions
  ADD CONSTRAINT calendar_oauth_sessions_poll_shape_check CHECK (
    (flow_kind='web' AND poll_interval_seconds IS NULL AND next_poll_at IS NULL)
    OR
    (flow_kind='device_code' AND poll_interval_seconds IS NOT NULL AND next_poll_at IS NOT NULL)
  );

CREATE INDEX calendar_oauth_sessions_device_poll_idx
  ON calendar_oauth_sessions(state_hash,next_poll_at)
  WHERE flow_kind='device_code' AND consumed_at IS NULL;

ALTER TABLE calendar_connections
  ADD COLUMN authorization_method text NOT NULL DEFAULT 'web'
    CHECK (authorization_method IN ('web','device_code'));

-- Rollback is safe only after every API process running device-code support has
-- stopped. Existing pending attempts can then be cancelled before dropping the
-- additive columns:
-- UPDATE calendar_oauth_sessions SET consumed_at=COALESCE(consumed_at,clock_timestamp())
--   WHERE flow_kind='device_code' AND consumed_at IS NULL;
-- ALTER TABLE calendar_connections DROP COLUMN authorization_method;
-- ALTER TABLE calendar_oauth_sessions DROP CONSTRAINT calendar_oauth_sessions_poll_shape_check;
-- DROP INDEX calendar_oauth_sessions_device_poll_idx;
-- ALTER TABLE calendar_oauth_sessions DROP COLUMN next_poll_at,
--   DROP COLUMN poll_interval_seconds,DROP COLUMN flow_kind;
