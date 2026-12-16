-- Household-bound assistant credentials. The migration number deliberately
-- follows the draft MCP migration range (052-074); the two credential models
-- remain separate and can be reconciled explicitly if MCP is later merged.

CREATE FUNCTION assistant_scopes_are_unique(scope_values text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT cardinality(scope_values) = (SELECT count(DISTINCT scope_value) FROM unnest(scope_values) scope_value)
$$;

CREATE TABLE assistant_access_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL REFERENCES installations(id),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  scopes text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_by_account_id uuid REFERENCES accounts(id) ON DELETE RESTRICT,
  creation_source text NOT NULL DEFAULT 'session' CHECK (creation_source IN ('session','cli')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (household_id,id),
  FOREIGN KEY (installation_id,household_id) REFERENCES households(installation_id,id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '366 days'),
  CHECK (cardinality(scopes) BETWEEN 1 AND 10),
  CHECK (assistant_scopes_are_unique(scopes)),
  CHECK ((creation_source='session' AND created_by_account_id IS NOT NULL) OR (creation_source='cli' AND created_by_account_id IS NULL)),
  CHECK (scopes <@ ARRAY[
    'mcp:people:read',
    'mcp:displays:read',
    'mcp:displays:setup:read',
    'mcp:displays:layout:write',
    'mcp:displays:appearance:write',
    'assistant:display-grants:write',
    'assistant:plan-kinds:read',
    'assistant:plan-kinds:write',
    'assistant:plans:upload',
    'assistant:operations:read'
  ]::text[])
);

CREATE INDEX assistant_access_keys_household_idx
  ON assistant_access_keys(household_id,created_at,id);
CREATE INDEX assistant_access_keys_active_idx
  ON assistant_access_keys(token_hash,expires_at)
  WHERE revoked_at IS NULL;

-- Rollback: revoke all assistant keys before running older code. The table can
-- then be dropped; no household content is changed by this migration.
