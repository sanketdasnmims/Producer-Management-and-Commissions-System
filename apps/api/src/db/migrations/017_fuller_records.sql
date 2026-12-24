-- FIX-21: the rest of a producer's record.
ALTER TABLE producer.party ADD COLUMN birth_date date;
CREATE TABLE producer.party_contact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN ('EMAIL', 'PHONE', 'ADDRESS')),
  label text NOT NULL,
  value text NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON producer.party_contact (tenant_id, party_id);
COMMENT ON TABLE producer.party_contact IS 'More emails, phones and addresses. The main ones stay on the producer.';

-- FIX-22: the rest of a policy.
ALTER TABLE sales.policy ADD COLUMN servicing_id uuid REFERENCES producer.party;
ALTER TABLE sales.policy ADD COLUMN premium_mode text CHECK (premium_mode IN
  ('MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL', 'SINGLE'));
ALTER TABLE sales.policy ADD COLUMN paid_by text CHECK (paid_by IN
  ('BANK_DRAFT', 'CARD', 'CHECK', 'PAYROLL', 'DIRECT_BILL'));

-- FIX-18: hours by type, and courses with a link to start.
ALTER TABLE producer.education_credit ADD COLUMN kind text NOT NULL DEFAULT 'GENERAL';
ALTER TABLE catalog.state_rule ADD COLUMN education_kinds jsonb NOT NULL DEFAULT '{}';
CREATE TABLE catalog.course (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  kind text NOT NULL,
  provider text NOT NULL,
  hours numeric(5, 1) CHECK (hours > 0),
  states text[] NOT NULL DEFAULT '{}',
  lines text[] NOT NULL DEFAULT '{}',
  link text NOT NULL DEFAULT '',
  effective_from date NOT NULL,
  effective_to date,
  UNIQUE (tenant_id, name, provider)
);
COMMENT ON TABLE catalog.course IS 'Courses producers can take, who gives them, and where to start.';

-- FIX-19: approved while something is still open, with a last day for each.
CREATE TABLE producer.approval_condition (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  case_id uuid NOT NULL REFERENCES producer.onboarding_case,
  party_id uuid NOT NULL REFERENCES producer.party,
  step text NOT NULL,
  label text NOT NULL,
  due_on date NOT NULL,
  set_by text NOT NULL,
  met_at timestamptz,
  UNIQUE (case_id, step)
);
COMMENT ON TABLE producer.approval_condition IS 'What an approved producer still has to finish. After the last day they cannot sell until it is done.';

-- FIX-43: contact details sent to the license registry, so the states have them too.
CREATE TABLE producer.registry_update (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  contact jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('WAITING', 'SENT')),
  reference text,
  asked_by text NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
COMMENT ON TABLE producer.registry_update IS 'Contact details a producer asked us to pass on to the states, and whether they went.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['producer.party_contact', 'catalog.course', 'producer.approval_condition', 'producer.registry_update'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
