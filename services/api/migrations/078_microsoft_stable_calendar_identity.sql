-- The app (client) ID each calendar account approved. It is not a secret. The
-- existing provider_client_id_hash follows the current registration and is
-- overwritten when the app changes, so it cannot tell which app was approved.
-- Null on connections approved before this migration; those keep the old rule.
ALTER TABLE calendar_connections
  ADD COLUMN authorized_client_id text
  CHECK (authorized_client_id IS NULL OR length(authorized_client_id) BETWEEN 1 AND 1000);

-- Rollback: earlier code ignores this additive column.
