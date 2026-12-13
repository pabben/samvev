CREATE TABLE plan_kinds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  key text NOT NULL CHECK(key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name_nb text NOT NULL CHECK(length(name_nb) BETWEEN 1 AND 80),
  name_en text NOT NULL CHECK(length(name_en) BETWEEN 1 AND 80),
  builtin boolean NOT NULL DEFAULT false,
  retention_months integer CHECK(retention_months BETWEEN 1 AND 120),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(household_id,id),
  UNIQUE(household_id,key)
);

CREATE TABLE plan_household_usage (
  household_id uuid PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
  document_count integer NOT NULL DEFAULT 0 CHECK(document_count>=0),
  stored_bytes bigint NOT NULL DEFAULT 0 CHECK(stored_bytes>=0),
  max_bytes bigint NOT NULL DEFAULT 1073741824 CHECK(max_bytes>0 AND max_bytes<=10737418240),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO plan_household_usage(household_id) SELECT id FROM households;

CREATE FUNCTION create_builtin_plan_kinds(target_household uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO plan_kinds(household_id,key,name_nb,name_en,builtin,retention_months) VALUES
    (target_household,'weekly','Ukeplan','Weekly plan',true,12),
    (target_household,'training','Treningsplan','Training plan',true,12),
    (target_household,'match','Kampoppsett','Match schedule',true,12),
    (target_household,'other','Annet','Other',true,24)
  ON CONFLICT(household_id,key) DO NOTHING
$$;
SELECT create_builtin_plan_kinds(id) FROM households;
CREATE FUNCTION create_household_plan_kinds() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM create_builtin_plan_kinds(NEW.id); RETURN NEW; END $$;
CREATE TRIGGER households_plan_kinds AFTER INSERT ON households FOR EACH ROW EXECUTE FUNCTION create_household_plan_kinds();
CREATE FUNCTION create_household_plan_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO plan_household_usage(household_id) VALUES(NEW.id) ON CONFLICT(household_id) DO NOTHING; RETURN NEW; END $$;
CREATE TRIGGER households_plan_usage AFTER INSERT ON households FOR EACH ROW EXECUTE FUNCTION create_household_plan_usage();

CREATE TABLE plan_upload_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  created_by_account_id uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  UNIQUE(household_id,id)
);
CREATE INDEX plan_upload_credentials_household_idx ON plan_upload_credentials(household_id,created_at,id);

CREATE TABLE plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  subject_person_id uuid,
  kind_id uuid NOT NULL,
  title text CHECK(title IS NULL OR length(title) BETWEEN 1 AND 160),
  content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[a-f0-9]{64}$'),
  original_pdf bytea NOT NULL CHECK(octet_length(original_pdf) BETWEEN 5 AND 20971520),
  original_bytes integer GENERATED ALWAYS AS (octet_length(original_pdf)) STORED,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','ready','failed')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  failure_code text CHECK(failure_code IS NULL OR failure_code IN ('invalid_pdf','encrypted_pdf','page_limit','text_limit','timeout','extract_failed')),
  extracted_text text CHECK(extracted_text IS NULL OR length(extracted_text)<=200000),
  summary text CHECK(summary IS NULL OR length(summary)<=1000),
  reminders jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(reminders)='array' AND jsonb_array_length(reminders)<=100),
  period_start date,
  period_end date,
  period_week integer CHECK(period_week IS NULL OR period_week BETWEEN 1 AND 53),
  period_source text CHECK(period_source IS NULL OR period_source IN ('document','fallback')),
  current boolean NOT NULL DEFAULT false,
  replaced_by_id uuid,
  retention_until date,
  uploaded_by_credential_id uuid,
  processing_token uuid,
  processing_lease_expires_at timestamptz,
  processing_attempts integer NOT NULL DEFAULT 0 CHECK(processing_attempts BETWEEN 0 AND 10),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(household_id,id),
  UNIQUE(household_id,content_sha256),
  CHECK((period_start IS NULL)=(period_end IS NULL)),
  CHECK(period_end IS NULL OR period_end>=period_start),
  CHECK(status='processing' OR (processing_token IS NULL AND processing_lease_expires_at IS NULL)),
  FOREIGN KEY(household_id,subject_person_id) REFERENCES persons(household_id,id) ON DELETE CASCADE,
  FOREIGN KEY(household_id,kind_id) REFERENCES plan_kinds(household_id,id),
  FOREIGN KEY(household_id,uploaded_by_credential_id) REFERENCES plan_upload_credentials(household_id,id) ON DELETE SET NULL (uploaded_by_credential_id),
  FOREIGN KEY(household_id,replaced_by_id) REFERENCES plans(household_id,id) ON DELETE SET NULL (replaced_by_id)
);
CREATE INDEX plans_archive_idx ON plans(household_id,created_at DESC,id DESC);
CREATE INDEX plans_pending_idx ON plans(status,processing_lease_expires_at,created_at,id) WHERE status IN ('pending','processing');
CREATE UNIQUE INDEX plans_one_current_period_idx ON plans(household_id,COALESCE(subject_person_id,'00000000-0000-0000-0000-000000000000'::uuid),kind_id,period_start,period_end) WHERE current;
CREATE INDEX plans_retention_idx ON plans(retention_until,id) WHERE retention_until IS NOT NULL;

CREATE FUNCTION update_plan_household_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    UPDATE plan_household_usage SET document_count=document_count+1,stored_bytes=stored_bytes+NEW.original_bytes,updated_at=clock_timestamp() WHERE household_id=NEW.household_id;
    RETURN NEW;
  ELSIF TG_OP='DELETE' THEN
    UPDATE plan_household_usage SET document_count=document_count-1,stored_bytes=stored_bytes-OLD.original_bytes,updated_at=clock_timestamp() WHERE household_id=OLD.household_id;
    RETURN OLD;
  ELSE
    UPDATE plan_household_usage SET stored_bytes=stored_bytes+NEW.original_bytes-OLD.original_bytes,updated_at=clock_timestamp() WHERE household_id=NEW.household_id;
    RETURN NEW;
  END IF;
END $$;
CREATE TRIGGER plans_household_usage AFTER INSERT OR UPDATE OF original_pdf OR DELETE ON plans FOR EACH ROW EXECUTE FUNCTION update_plan_household_usage();

CREATE TABLE display_plan_grants (
  household_id uuid NOT NULL,
  display_id uuid NOT NULL,
  summary_read boolean NOT NULL DEFAULT false,
  original_read boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(display_id),
  CHECK(NOT original_read OR summary_read),
  FOREIGN KEY(household_id,display_id) REFERENCES displays(household_id,id) ON DELETE CASCADE
);
INSERT INTO display_plan_grants(household_id,display_id) SELECT household_id,id FROM displays;
CREATE FUNCTION create_display_plan_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO display_plan_grants(household_id,display_id) VALUES(NEW.household_id,NEW.id) ON CONFLICT(display_id) DO NOTHING; RETURN NEW; END $$;
CREATE TRIGGER displays_plan_grant AFTER INSERT ON displays FOR EACH ROW EXECUTE FUNCTION create_display_plan_grant();

CREATE TRIGGER plans_projection_notify AFTER INSERT OR UPDATE OR DELETE ON plans FOR EACH ROW EXECUTE FUNCTION notify_display_projection();
CREATE TRIGGER display_plan_grants_projection_notify AFTER INSERT OR UPDATE OR DELETE ON display_plan_grants FOR EACH ROW EXECUTE FUNCTION notify_display_projection();

ALTER TABLE display_setups DROP CONSTRAINT display_setups_cards_check;
ALTER TABLE display_setups ADD CONSTRAINT display_setups_cards_check
  CHECK (jsonb_typeof(cards)='array' AND jsonb_array_length(cards)<=15);
ALTER TABLE display_setups DROP CONSTRAINT display_setups_card_order_check;
ALTER TABLE display_setups ADD CONSTRAINT display_setups_card_order_check
  CHECK (jsonb_typeof(card_order)='array' AND jsonb_array_length(card_order)<=15);
