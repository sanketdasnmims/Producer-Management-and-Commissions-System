-- Every business table carries tenant_id and gets a row-level security policy at the end of this file.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  brand_color text NOT NULL DEFAULT '#0b6b3a',
  uses_sample_data boolean NOT NULL DEFAULT false
);

CREATE TABLE party (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('PERSON', 'BUSINESS')),
  name text NOT NULL,
  npn text,
  email text,
  channel text NOT NULL DEFAULT 'INDEPENDENT',
  home_state text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PROSPECT', 'ACTIVE', 'TERMINATED')),
  pay_frequency text NOT NULL DEFAULT 'MONTHLY'
    CHECK (pay_frequency IN ('WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY')),
  bank_last4 text,
  bank_changed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, npn)
);

CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  roles text[] NOT NULL,
  party_id uuid REFERENCES party
);

CREATE TABLE session (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE license (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  state text NOT NULL,
  number text NOT NULL,
  line_of_authority text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'LAPSED')),
  effective_from date NOT NULL,
  expires_on date NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, party_id, state, line_of_authority)
);

CREATE TABLE appointment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  state text NOT NULL,
  line_of_authority text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REJECTED', 'TERMINATED')),
  effective_from date,
  file_by date,
  reference text,
  note text,
  ended_on date,
  for_cause boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE training_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  course text NOT NULL,
  provider text NOT NULL,
  completed_on date NOT NULL,
  verified boolean NOT NULL DEFAULT false
);

CREATE TABLE credential_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  kind text NOT NULL CHECK (kind IN ('BACKGROUND', 'SANCTIONS', 'INSURANCE')),
  result text NOT NULL CHECK (result IN ('CLEAR', 'REVIEW', 'PENDING', 'FAILED')),
  detail text NOT NULL DEFAULT '',
  limit_amount numeric(14, 2),
  expires_on date,
  decided_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, party_id, kind)
);

CREATE TABLE state_rule (
  tenant_id uuid NOT NULL REFERENCES tenant,
  state text NOT NULL,
  appointment_rule text NOT NULL CHECK (appointment_rule IN ('BEFORE_SALE', 'FIRST_BUSINESS', 'NONE')),
  filing_days int NOT NULL DEFAULT 15,
  PRIMARY KEY (tenant_id, state)
);

CREATE TABLE training_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_line text NOT NULL,
  state text,
  course text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (tenant_id, product_line, state, course)
);

CREATE TABLE onboarding_case (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  access_hash text NOT NULL,
  party_id uuid NOT NULL REFERENCES party,
  status text NOT NULL CHECK (status IN ('IN_PROGRESS', 'REVIEW', 'COMPLIANCE', 'APPROVED', 'DECLINED')),
  requested_states text[] NOT NULL,
  requested_lines text[] NOT NULL,
  consent_at timestamptz,
  signed_name text,
  signed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE contract (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  level text NOT NULL,
  advance_months int NOT NULL DEFAULT 0 CHECK (advance_months BETWEEN 0 AND 12),
  recovery_pct numeric(5, 2) NOT NULL DEFAULT 50 CHECK (recovery_pct BETWEEN 0 AND 100),
  effective_from date NOT NULL,
  effective_to date
);

CREATE TABLE hierarchy_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  lower_id uuid NOT NULL REFERENCES party,
  upper_id uuid NOT NULL REFERENCES party,
  kind text NOT NULL,
  product_line text,
  effective_from date NOT NULL,
  effective_to date,
  reason text NOT NULL DEFAULT '',
  CHECK (lower_id <> upper_id)
);

CREATE TABLE product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL,
  name text NOT NULL,
  product_line text NOT NULL CHECK (product_line IN ('PC', 'LIFE', 'ANNUITY', 'GROUP')),
  line_of_authority text NOT NULL,
  term_months int NOT NULL DEFAULT 12,
  chargeback_rule jsonb NOT NULL,
  UNIQUE (tenant_id, code)
);

CREATE TABLE compensation_limit (
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_line text NOT NULL,
  state text NOT NULL,
  limit_pct numeric(7, 4) NOT NULL,
  PRIMARY KEY (tenant_id, product_line, state)
);

CREATE TABLE commission_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL,
  name text NOT NULL,
  method text NOT NULL,
  basis text NOT NULL,
  bands jsonb NOT NULL DEFAULT '[]',
  excess_rate_pct numeric(9, 4),
  renewal_hierarchy text NOT NULL DEFAULT 'AT_ISSUE',
  UNIQUE (tenant_id, code)
);

CREATE TABLE commission_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  plan_code text NOT NULL,
  product_code text,
  state text,
  level text NOT NULL,
  year_from int NOT NULL,
  year_to int NOT NULL,
  value numeric(12, 4) NOT NULL CHECK (value >= 0),
  effective_from date NOT NULL,
  effective_to date,
  CHECK (year_from <= year_to)
);

CREATE TABLE policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  product_id uuid NOT NULL REFERENCES product,
  state text NOT NULL,
  customer text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'IN_FORCE', 'ENDED')),
  sale_date date NOT NULL,
  effective_on date NOT NULL,
  term_ends_on date NOT NULL,
  ended_on date,
  end_reason text,
  annual_premium numeric(14, 2) NOT NULL,
  monthly_premium numeric(14, 2) NOT NULL,
  target_premium numeric(14, 2),
  UNIQUE (tenant_id, number)
);

CREATE TABLE policy_seller (
  tenant_id uuid NOT NULL REFERENCES tenant,
  policy_id uuid NOT NULL REFERENCES policy,
  party_id uuid NOT NULL REFERENCES party,
  plan_code text NOT NULL,
  premium_pct numeric(7, 4) NOT NULL CHECK (premium_pct > 0 AND premium_pct <= 100),
  credit_pct numeric(7, 4) NOT NULL,
  ineligible_because text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (policy_id, party_id)
);

CREATE TABLE premium_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES tenant,
  source_event_id text NOT NULL,
  policy_id uuid REFERENCES policy,
  policy_number text NOT NULL,
  kind text NOT NULL,
  amount numeric(14, 2) NOT NULL,
  event_date date NOT NULL,
  reason text,
  status text NOT NULL CHECK (status IN ('POSTED', 'SUSPENSE')),
  UNIQUE (tenant_id, source_event_id)
);

CREATE TABLE commission_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  frequency text NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL CHECK (status IN ('PREPARED', 'APPROVED', 'PAID')),
  prepared_by uuid NOT NULL REFERENCES app_user,
  approved_by uuid REFERENCES app_user,
  paid_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, frequency, period_end),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by)
);

CREATE TABLE commission_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  policy_id uuid REFERENCES policy,
  event_id uuid REFERENCES premium_event,
  seller_id uuid REFERENCES party,
  kind text NOT NULL CHECK (kind IN
    ('COMMISSION', 'OVERRIDE', 'ADVANCE', 'RECOVERY', 'CHARGEBACK', 'ADJUSTMENT', 'BONUS')),
  status text NOT NULL CHECK (status IN ('READY', 'HELD', 'CANCELLED')),
  amount numeric(14, 2) NOT NULL,
  basis_amount numeric(14, 2) NOT NULL DEFAULT 0,
  rate numeric(12, 4) NOT NULL DEFAULT 0,
  plan_code text,
  hold_reason text,
  trace jsonb NOT NULL DEFAULT '[]',
  corrects_id uuid REFERENCES commission_line,
  run_id uuid REFERENCES commission_run,
  earned_on date NOT NULL
);

CREATE TABLE advance_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  policy_id uuid NOT NULL REFERENCES policy,
  party_id uuid NOT NULL REFERENCES party,
  advanced numeric(14, 2) NOT NULL,
  repaid numeric(14, 2) NOT NULL DEFAULT 0,
  recovered numeric(14, 2) NOT NULL DEFAULT 0,
  written_off numeric(14, 2) NOT NULL DEFAULT 0,
  recovery_pct numeric(5, 2),
  paused_until date,
  opened_on date NOT NULL,
  UNIQUE (policy_id, party_id),
  CHECK (repaid + recovered + written_off <= advanced)
);

CREATE TABLE payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL REFERENCES commission_run ON DELETE CASCADE,
  party_id uuid NOT NULL REFERENCES party,
  opening_balance numeric(14, 2) NOT NULL,
  activity numeric(14, 2) NOT NULL,
  paid numeric(14, 2) NOT NULL CHECK (paid >= 0),
  closing_balance numeric(14, 2) NOT NULL,
  hold_reason text,
  unusual text,
  UNIQUE (run_id, party_id),
  CHECK (opening_balance + activity - paid = closing_balance)
);

CREATE TABLE journal_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL REFERENCES commission_run,
  account text NOT NULL,
  debit numeric(14, 2) NOT NULL DEFAULT 0,
  credit numeric(14, 2) NOT NULL DEFAULT 0
);

CREATE TABLE incentive_program (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL,
  product_line text,
  period_start date NOT NULL,
  period_end date NOT NULL,
  levels jsonb NOT NULL,
  finalized_on date
);

CREATE TABLE dispute (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigserial,
  tenant_id uuid NOT NULL REFERENCES tenant,
  party_id uuid NOT NULL REFERENCES party,
  line_id uuid REFERENCES commission_line,
  status text NOT NULL CHECK (status IN ('ANSWERED', 'WITH_PERSON', 'CLOSED')),
  finding text NOT NULL CHECK (finding IN ('PAY_RIGHT', 'PAY_WRONG', 'NEEDS_PERSON')),
  proposed_amount numeric(14, 2),
  reopened boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE dispute_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES tenant,
  dispute_id uuid NOT NULL REFERENCES dispute,
  author text NOT NULL CHECK (author IN ('PRODUCER', 'AI', 'PERSON')),
  author_name text NOT NULL,
  body text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE work_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  type text NOT NULL,
  title text NOT NULL,
  detail text NOT NULL,
  subject_type text NOT NULL,
  subject_id uuid NOT NULL,
  permission text NOT NULL,
  amount numeric(14, 2) NOT NULL DEFAULT 0,
  blocks_producer boolean NOT NULL DEFAULT false,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE')),
  assignee_id uuid REFERENCES app_user,
  outcome text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_open_item_per_subject
  ON work_item (tenant_id, type, subject_id) WHERE status = 'OPEN';

CREATE TABLE parameter (
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE change_set (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigserial,
  tenant_id uuid NOT NULL REFERENCES tenant,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'TESTED', 'LIVE', 'UNDONE', 'DISCARDED')),
  changes jsonb NOT NULL DEFAULT '[]',
  effect jsonb,
  undo jsonb,
  by_agent boolean NOT NULL DEFAULT false,
  prompt text,
  created_by uuid NOT NULL REFERENCES app_user,
  released_by uuid REFERENCES app_user,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);

CREATE TABLE audit_event (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  via text NOT NULL DEFAULT 'PERSON' CHECK (via IN ('PERSON', 'AGENT', 'SYSTEM')),
  action text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  summary text NOT NULL,
  before jsonb,
  after jsonb
);

CREATE INDEX ON license (tenant_id, party_id);
CREATE INDEX ON contract (tenant_id, party_id);
CREATE INDEX ON hierarchy_link (tenant_id, lower_id);
CREATE INDEX ON hierarchy_link (tenant_id, upper_id);
CREATE INDEX ON commission_rate (tenant_id, plan_code);
CREATE INDEX ON policy_seller (tenant_id, party_id);
CREATE INDEX ON premium_event (tenant_id, policy_id, seq);
CREATE INDEX ON commission_line (tenant_id, party_id, run_id);
CREATE INDEX ON commission_line (tenant_id, event_id);
CREATE INDEX ON commission_line (tenant_id, policy_id);
CREATE INDEX ON audit_event (tenant_id, subject_type, subject_id);

-- History cannot be rewritten, by anyone (NFR-12).
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The audit log cannot be changed';
END $$;
CREATE TRIGGER audit_is_append_only BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- A line's amount and meaning are fixed once posted (ADR-004). Status and run may move.
CREATE FUNCTION refuse_line_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount <> OLD.amount OR NEW.party_id <> OLD.party_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'A posted line cannot be rewritten; post a correction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER line_amount_is_fixed BEFORE UPDATE ON commission_line
  FOR EACH ROW EXECUTE FUNCTION refuse_line_rewrite();

-- Tenant isolation (ADR-003). A query outside a tenant sees nothing.
DO $$
DECLARE t text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pmc_app') THEN
    CREATE ROLE pmc_app NOLOGIN;
  END IF;
  FOR t IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenant_id'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_only ON %I
         USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN tenant_id
         SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO pmc_app', t);
  END LOOP;
  ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
  CREATE POLICY own_tenant ON tenant
    USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);
  GRANT SELECT ON tenant TO pmc_app;
  REVOKE UPDATE, DELETE ON audit_event FROM pmc_app;
  -- Password hashes stay out of reach of business code.
  REVOKE ALL ON app_user FROM pmc_app;
  GRANT SELECT (id, tenant_id, email, name, roles, party_id) ON app_user TO pmc_app;
  GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO pmc_app;
  EXECUTE format('GRANT pmc_app TO %I', current_user);
END $$;
