CREATE TABLE producer.party (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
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
COMMENT ON TABLE producer.party IS 'A producer, agency or marketing organization. A person or a business, with one NPN.';

CREATE TABLE identity.app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('PRODUCER', 'OPERATIONS')),
  party_id uuid REFERENCES producer.party,
  -- A producer sign-in is always tied to one producer or agency, and operations never is.
  CHECK ((role = 'PRODUCER') = (party_id IS NOT NULL))
);
COMMENT ON TABLE identity.app_user IS 'Someone who signs in: a producer or agency, or an operations person.';

CREATE TABLE identity.session (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identity.app_user ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
COMMENT ON TABLE identity.session IS 'Open sign-ins. Only a hash of each token is kept.';

CREATE TABLE producer.license (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  state text NOT NULL,
  number text NOT NULL,
  line_of_authority text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'LAPSED')),
  effective_from date NOT NULL,
  expires_on date NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, party_id, state, line_of_authority)
);
CREATE INDEX ON producer.license (tenant_id, party_id);
COMMENT ON TABLE producer.license IS 'A state license and the line of authority it covers, as last seen at NIPR.';

CREATE TABLE producer.appointment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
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
COMMENT ON TABLE producer.appointment IS 'The carrier appointing a producer in a state. Ending one never deletes it.';

CREATE TABLE producer.training_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  course text NOT NULL,
  provider text NOT NULL,
  completed_on date NOT NULL,
  verified boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE producer.training_record IS 'Courses completed. Counts only once verified.';

CREATE TABLE producer.credential_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN ('BACKGROUND', 'SANCTIONS', 'INSURANCE')),
  result text NOT NULL CHECK (result IN ('CLEAR', 'REVIEW', 'PENDING', 'FAILED')),
  detail text NOT NULL DEFAULT '',
  limit_amount numeric(14, 2),
  expires_on date,
  decided_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, party_id, kind)
);
COMMENT ON TABLE producer.credential_check IS 'Latest background, sanctions and errors and omissions result per producer.';

CREATE TABLE producer.onboarding_case (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  access_hash text NOT NULL,
  party_id uuid NOT NULL REFERENCES producer.party,
  status text NOT NULL CHECK (status IN ('IN_PROGRESS', 'REVIEW', 'COMPLIANCE', 'APPROVED', 'DECLINED')),
  requested_states text[] NOT NULL,
  requested_lines text[] NOT NULL,
  consent_at timestamptz,
  signed_name text,
  signed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE producer.onboarding_case IS 'One application, from NPN to approval.';

CREATE TABLE producer.onboarding_answer (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  case_id uuid NOT NULL REFERENCES producer.onboarding_case ON DELETE CASCADE,
  question_key text NOT NULL,
  question text NOT NULL,
  answer text NOT NULL,
  PRIMARY KEY (case_id, question_key)
);
COMMENT ON TABLE producer.onboarding_answer IS 'Answers to the questions the carrier added to its own application.';

CREATE TABLE producer.contract (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  level text NOT NULL,
  advance_months int NOT NULL DEFAULT 0 CHECK (advance_months BETWEEN 0 AND 12),
  recovery_pct numeric(5, 2) NOT NULL DEFAULT 50 CHECK (recovery_pct BETWEEN 0 AND 100),
  effective_from date NOT NULL,
  effective_to date
);
CREATE INDEX ON producer.contract (tenant_id, party_id);
COMMENT ON TABLE producer.contract IS 'Commission level and advance terms, by date. A change adds a row.';

CREATE TABLE producer.hierarchy_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  lower_id uuid NOT NULL REFERENCES producer.party,
  upper_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL,
  product_line text,
  effective_from date NOT NULL,
  effective_to date,
  reason text NOT NULL DEFAULT '',
  CHECK (lower_id <> upper_id)
);
CREATE INDEX ON producer.hierarchy_link (tenant_id, lower_id);
CREATE INDEX ON producer.hierarchy_link (tenant_id, upper_id);
COMMENT ON TABLE producer.hierarchy_link IS 'Who is above whom, by date and product line. A move adds a row.';
