-- Approval only for what was applied for, a fuller application, contract endings, moved books,
-- advance limits, recovery that needs two people, and safer sign-in.
-- undo/009_safe_approval_and_changes.sql takes it all back.

CREATE TABLE producer.selling_authority (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  state text NOT NULL,
  product_line text NOT NULL CHECK (product_line IN ('PC', 'LIFE', 'ANNUITY', 'GROUP')),
  status text NOT NULL CHECK (status IN ('REQUESTED', 'APPROVED', 'DECLINED', 'ENDED')),
  reason text,
  asked_by text NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  decided_at timestamptz,
  UNIQUE (tenant_id, party_id, state, product_line)
);
COMMENT ON TABLE producer.selling_authority IS 'The states and lines the carrier approved a producer to sell. A license alone is never enough.';
-- Producers already selling keep every state and line they hold a license for. New ones get what they ask for.
INSERT INTO producer.selling_authority (tenant_id, party_id, state, product_line, status, asked_by, decided_by, decided_at)
  SELECT DISTINCT l.tenant_id, l.party_id, l.state, m.line, 'APPROVED', 'Upgrade', 'Upgrade', now()
  FROM producer.license l JOIN producer.party p ON p.id = l.party_id AND p.status = 'ACTIVE'
  JOIN (VALUES ('LIFE', 'LIFE'), ('LIFE', 'ANNUITY'), ('HEALTH', 'GROUP'), ('PROPERTY_CASUALTY', 'PC'))
    AS m (authority, line) ON m.authority = l.line_of_authority;

ALTER TABLE producer.party
  ADD COLUMN ended_on date,
  ADD COLUMN ended_reason text,
  ADD COLUMN ended_for_cause boolean,
  ADD COLUMN renewals_end_on date,
  ADD COLUMN mailing_address text NOT NULL DEFAULT '';

ALTER TABLE producer.onboarding_case
  ADD COLUMN principal_name text,
  ADD COLUMN principal_npn text,
  ADD COLUMN found jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN details_at timestamptz,
  ADD COLUMN terms jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN resume_hash text,
  ADD COLUMN corrections jsonb NOT NULL DEFAULT '[]';

CREATE TABLE producer.onboarding_disclosure (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  case_id uuid NOT NULL REFERENCES producer.onboarding_case ON DELETE CASCADE,
  question_key text NOT NULL,
  question text NOT NULL,
  answer boolean NOT NULL,
  explanation text NOT NULL DEFAULT '',
  details jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (case_id, question_key)
);
COMMENT ON TABLE producer.onboarding_disclosure IS 'Yes or no answers to the background questions, with what the applicant explained.';

ALTER TABLE producer.invitation
  ADD COLUMN terms jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN agency_id uuid REFERENCES producer.party;
ALTER TABLE producer.document ADD COLUMN reading jsonb;
ALTER TABLE producer.credential_check ADD COLUMN notice_on date;

ALTER TABLE producer.contract
  ADD COLUMN advance_cap numeric(14, 2) CHECK (advance_cap >= 0),
  ADD COLUMN advance_cap_months int NOT NULL DEFAULT 12 CHECK (advance_cap_months BETWEEN 1 AND 60);
ALTER TABLE compensation.commission_plan ADD COLUMN advance_cap numeric(14, 2) CHECK (advance_cap >= 0);
ALTER TABLE catalog.product ADD COLUMN advance_months int CHECK (advance_months BETWEEN 0 AND 12);

CREATE TABLE compensation.level (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  code text NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (tenant_id, code)
);
COMMENT ON TABLE compensation.level IS 'The name each commission level is shown under. The carrier can rename them.';

CREATE TABLE compensation.recovery_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  account_id uuid NOT NULL REFERENCES compensation.advance_account,
  change jsonb NOT NULL,
  reason text NOT NULL,
  asked_by uuid NOT NULL REFERENCES identity.app_user,
  asked_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'APPROVED', 'DECLINED')),
  decided_by uuid REFERENCES identity.app_user,
  decided_at timestamptz,
  -- Whoever asks can never be the one who approves.
  CHECK (status <> 'APPROVED' OR decided_by <> asked_by)
);
CREATE UNIQUE INDEX one_open_recovery_request ON compensation.recovery_request (account_id) WHERE status = 'WAITING';
COMMENT ON TABLE compensation.recovery_request IS 'A change to how an advance is recovered. A second person approves it before it counts.';
ALTER TABLE compensation.advance_account ADD COLUMN per_run numeric(14, 2) CHECK (per_run > 0);

CREATE TABLE sales.policy_transfer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  policy_id uuid NOT NULL REFERENCES sales.policy,
  -- The seller on the original sale, so a policy can move more than once.
  seller_id uuid NOT NULL REFERENCES producer.party,
  from_id uuid NOT NULL REFERENCES producer.party,
  to_id uuid NOT NULL REFERENCES producer.party,
  effective_from date NOT NULL,
  ineligible_because text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL,
  moved_by text NOT NULL,
  moved_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_id <> to_id),
  UNIQUE (policy_id, seller_id, effective_from)
);
COMMENT ON TABLE sales.policy_transfer IS 'A policy moved to another producer from a date. Commission before that date stays where it was.';

CREATE VIEW sales.policy_holder WITH (security_invoker = true) AS
  SELECT s.tenant_id, s.policy_id, s.party_id AS seller_id, s.plan_code, s.premium_pct, s.credit_pct,
         coalesce((SELECT t.to_id FROM sales.policy_transfer t WHERE t.policy_id = s.policy_id
           AND t.seller_id = s.party_id AND t.effective_from <= current_date
           ORDER BY t.effective_from DESC LIMIT 1), s.party_id) AS party_id
  FROM sales.policy_seller s;
COMMENT ON VIEW sales.policy_holder IS 'Who each policy belongs to today, after any move.';
GRANT SELECT ON sales.policy_holder TO pmc_app;

CREATE TABLE config.saved_view (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  path text NOT NULL,
  owner_id uuid NOT NULL REFERENCES identity.app_user,
  shared boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE config.saved_view IS 'A list with its filters, under a name, for one person or everyone.';

ALTER TABLE identity.app_user
  ADD COLUMN failed_tries int NOT NULL DEFAULT 0,
  ADD COLUMN locked_until timestamptz,
  ADD COLUMN second_step bytea,
  ADD COLUMN second_step_on boolean NOT NULL DEFAULT false,
  ADD COLUMN second_step_last bigint;
CREATE TABLE identity.password_reset (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identity.app_user ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
COMMENT ON TABLE identity.password_reset IS 'Links to choose a new password. Each works once and only a hash is kept.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['producer.selling_authority', 'producer.onboarding_disclosure', 'compensation.level',
    'compensation.recovery_request', 'sales.policy_transfer', 'config.saved_view'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
INSERT INTO compensation.level (tenant_id, code, name)
  SELECT t.id, l.code, l.name FROM identity.tenant t CROSS JOIN (VALUES ('IMO', 'Marketing organization'),
    ('BGA', 'Brokerage agency'), ('GA', 'General agency'), ('AGENCY', 'Agency'), ('BROKER', 'Broker'),
    ('STREET', 'Producer')) AS l (code, name);
