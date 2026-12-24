-- Contact details, license sync, filings, documents, education, invitations, notes and messages,
-- event repair, scenarios and saved reports. undo/008_record_workspace.sql takes it all back.

ALTER TABLE identity.app_user ADD COLUMN sees_sensitive boolean NOT NULL DEFAULT false;
-- Everyone in operations could see findings until now, so nobody loses anything today.
UPDATE identity.app_user SET sees_sensitive = true WHERE role = 'OPERATIONS';
GRANT SELECT (sees_sensitive), UPDATE (sees_sensitive) ON identity.app_user TO pmc_app;

CREATE TABLE identity.api_key (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  ending text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
COMMENT ON TABLE identity.api_key IS 'Keys other systems use to send events. Only a hash of each key is kept.';

ALTER TABLE producer.party
  ADD COLUMN phone text,
  ADD COLUMN address_line text,
  ADD COLUMN city text,
  ADD COLUMN postal_code text,
  ADD COLUMN contact_by text NOT NULL DEFAULT 'EMAIL' CHECK (contact_by IN ('EMAIL', 'TEXT', 'MAIL')),
  ADD COLUMN synced_at timestamptz,
  ADD COLUMN sync_source text,
  ADD COLUMN sync_problem text,
  ADD COLUMN pay_hold_reason text;

CREATE TABLE producer.simulated_registry (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  npn text NOT NULL,
  record jsonb,
  failing boolean NOT NULL DEFAULT false,
  filing text NOT NULL DEFAULT 'ACCEPT' CHECK (filing IN ('ACCEPT', 'REJECT', 'WAIT')),
  PRIMARY KEY (tenant_id, npn)
);
COMMENT ON TABLE producer.simulated_registry IS 'What the NIPR simulator answers for an NPN. Not used with a real connection.';
-- Carriers that already have producers keep the licenses they had when the simulator is first asked.
INSERT INTO producer.simulated_registry (tenant_id, npn, record)
  SELECT p.tenant_id, p.npn, jsonb_build_object('name', p.name, 'regulatoryActions', '[]'::jsonb,
    'appointments', '[]'::jsonb, 'licenses', jsonb_agg(jsonb_build_object('state', l.state,
      'number', l.number, 'lineOfAuthority', l.line_of_authority, 'status', l.status,
      'effectiveFrom', l.effective_from, 'expiresOn', l.expires_on)))
  FROM producer.party p JOIN producer.license l ON l.party_id = p.id
  WHERE p.npn IS NOT NULL GROUP BY p.tenant_id, p.npn, p.name;

ALTER TABLE producer.appointment ADD COLUMN renews_on date;

CREATE TABLE producer.appointment_filing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  appointment_id uuid REFERENCES producer.appointment,
  action text NOT NULL CHECK (action IN ('APPOINT', 'RENEW', 'END')),
  state text NOT NULL,
  line_of_authority text NOT NULL,
  status text NOT NULL CHECK (status IN ('DRAFT', 'SUBMITTED', 'ACCEPTED', 'REJECTED')),
  reason text,
  reference text,
  fee numeric(8, 2),
  due_on date,
  tries int NOT NULL DEFAULT 0,
  for_cause boolean,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  decided_at timestamptz
);
CREATE INDEX ON producer.appointment_filing (tenant_id, party_id);
-- One open request per producer, state and line, so a second sale never files twice.
CREATE UNIQUE INDEX one_open_filing ON producer.appointment_filing
  (tenant_id, party_id, action, state, line_of_authority) WHERE status IN ('DRAFT', 'SUBMITTED', 'REJECTED');
COMMENT ON TABLE producer.appointment_filing IS 'Each request sent to a state: appoint, renew or end, with its answer and expected fee.';

ALTER TABLE catalog.state_rule
  ADD COLUMN appointment_fee numeric(8, 2),
  ADD COLUMN renewal_fee numeric(8, 2),
  ADD COLUMN education_hours int,
  ADD COLUMN education_months int NOT NULL DEFAULT 24;

CREATE TABLE producer.document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN
    ('INSURANCE', 'W9', 'VOIDED_CHECK', 'SIGNED_CONTRACT', 'TRAINING', 'BACKGROUND', 'OTHER')),
  name text NOT NULL,
  media_type text NOT NULL,
  size int NOT NULL,
  sealed bytea NOT NULL,
  sensitive boolean NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'ACCEPTED', 'REJECTED', 'REPLACED')),
  reason text,
  expires_on date,
  uploaded_by text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by text,
  reviewed_at timestamptz
);
CREATE INDEX ON producer.document (tenant_id, party_id);
COMMENT ON TABLE producer.document IS 'Files kept for a producer. The contents are encrypted by the app before they are stored.';

CREATE TABLE producer.education_credit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  state text NOT NULL,
  course text NOT NULL,
  provider text NOT NULL,
  hours numeric(5, 1) NOT NULL CHECK (hours > 0),
  completed_on date NOT NULL
);
CREATE INDEX ON producer.education_credit (tenant_id, party_id);
COMMENT ON TABLE producer.education_credit IS 'Continuing education hours, counted against each state''s requirement.';

CREATE TABLE producer.invitation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  token_hash text NOT NULL UNIQUE,
  invited_by text NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  expires_on date NOT NULL,
  case_id uuid REFERENCES producer.onboarding_case,
  withdrawn_at timestamptz
);
COMMENT ON TABLE producer.invitation IS 'Links staff sent to producers so they can start an application.';

ALTER TABLE producer.onboarding_case
  ADD COLUMN owner_id uuid REFERENCES identity.app_user,
  ADD COLUMN source text NOT NULL DEFAULT 'LINK' CHECK (source IN ('LINK', 'INVITATION')),
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN decision_reason text;
UPDATE producer.onboarding_case SET submitted_at = coalesce(signed_at, updated_at), decided_at = updated_at
  WHERE status IN ('APPROVED', 'DECLINED');

CREATE TABLE producer.payment_method (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  bank_name text NOT NULL,
  holder text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('CHECKING', 'SAVINGS')),
  account_last4 text NOT NULL,
  token text NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE UNIQUE INDEX one_active_method ON producer.payment_method (tenant_id, party_id) WHERE ended_at IS NULL;
COMMENT ON TABLE producer.payment_method IS 'Where a producer is paid. The bank numbers are held by the payment provider; only a token and four digits are here.';

CREATE TABLE service.note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  subject_type text NOT NULL CHECK (subject_type IN ('party', 'policy', 'onboarding_case')),
  subject_id uuid NOT NULL,
  body text NOT NULL,
  author text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON service.note (tenant_id, subject_type, subject_id);
COMMENT ON TABLE service.note IS 'Notes staff leave on a producer, a policy or an application. Producers never see them.';

CREATE TABLE service.message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid REFERENCES producer.party,
  recipient text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  -- Stops the daily job from sending the same warning twice.
  once_key text,
  simulated boolean NOT NULL,
  sent_by text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, once_key)
);
COMMENT ON TABLE service.message IS 'Emails sent to producers. In the demo they are recorded and not sent.';

ALTER TABLE sales.premium_event DROP CONSTRAINT premium_event_status_check;
ALTER TABLE sales.premium_event
  ADD CONSTRAINT premium_event_status_check CHECK (status IN ('POSTED', 'SUSPENSE', 'CORRECTED', 'DISMISSED')),
  ADD COLUMN resolved_by text,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolution text,
  ADD COLUMN corrects_event_id uuid REFERENCES sales.premium_event;

ALTER TABLE payout.journal_entry
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN posted_on date,
  ADD COLUMN memo text NOT NULL DEFAULT '';
UPDATE payout.journal_entry j SET posted_on = r.paid_on FROM payout.commission_run r WHERE r.id = j.run_id;

CREATE TABLE compensation.scenario (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  changes jsonb NOT NULL DEFAULT '[]',
  assumptions jsonb NOT NULL DEFAULT '{"months":12,"growthPct":0,"lapsePct":0}',
  result jsonb,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_from <= period_to)
);
COMMENT ON TABLE compensation.scenario IS 'What-if copies of plans and bonuses, run over a past period. They never touch live pay.';

CREATE TABLE config.saved_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  report text NOT NULL,
  filters jsonb NOT NULL DEFAULT '{}',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE config.saved_report IS 'A report with the filters someone chose.';

CREATE TABLE config.job_run (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  job text NOT NULL,
  ran_on date NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  result jsonb NOT NULL,
  PRIMARY KEY (tenant_id, job, ran_on)
);
COMMENT ON TABLE config.job_run IS 'One row per daily job and day, so a job runs once however often it is asked.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identity.api_key', 'producer.simulated_registry', 'producer.appointment_filing',
    'producer.document', 'producer.education_credit', 'producer.invitation', 'producer.payment_method',
    'service.note', 'service.message', 'compensation.scenario', 'config.saved_report', 'config.job_run'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
