-- Pay split between accounts, bonus schedules and exceptions, rates by age and face amount,
-- and appointments per legal entity. undo/012_pay_splits_bonuses_and_rates.sql takes it back.

-- Splitting pay ---------------------------------------------------------------------------------
ALTER TABLE producer.payment_method
  ADD COLUMN is_main boolean NOT NULL DEFAULT true,
  -- An account in someone else's name waits until a person confirms the payee.
  ADD COLUMN confirmed_by text;
DROP INDEX producer.one_active_method;
CREATE UNIQUE INDEX one_active_method ON producer.payment_method (tenant_id, party_id)
  WHERE ended_at IS NULL AND is_main;
CREATE TABLE payout.pay_split (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  effective_from date NOT NULL,
  -- An empty list means everything goes to the main account again.
  rules jsonb NOT NULL,
  made_by text NOT NULL,
  made_on date NOT NULL,
  UNIQUE (tenant_id, party_id, effective_from)
);
COMMENT ON TABLE payout.pay_split IS 'How a producer''s pay is divided between accounts, from a date.';
CREATE TABLE payout.payment_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  payment_id uuid NOT NULL REFERENCES payout.payment ON DELETE CASCADE,
  method_id uuid NOT NULL REFERENCES producer.payment_method,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0)
);
CREATE INDEX ON payout.payment_part (tenant_id, payment_id);
COMMENT ON TABLE payout.payment_part IS 'The part of one payment that goes to one account.';

-- Bonus programs --------------------------------------------------------------------------------
ALTER TABLE compensation.incentive_program
  ADD COLUMN pay_schedule text NOT NULL DEFAULT 'ONCE' CHECK (pay_schedule IN ('ONCE', 'MONTHLY', 'QUARTERLY')),
  ADD COLUMN final_after_days int NOT NULL DEFAULT 0 CHECK (final_after_days BETWEEN 0 AND 365),
  ADD COLUMN filters jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN paid_through date;
CREATE TABLE compensation.incentive_payout (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  program_id uuid NOT NULL REFERENCES compensation.incentive_program,
  party_id uuid NOT NULL REFERENCES producer.party,
  through date NOT NULL,
  level text,
  amount numeric(14, 2) NOT NULL,
  is_final boolean NOT NULL
);
CREATE INDEX ON compensation.incentive_payout (tenant_id, program_id, party_id);
COMMENT ON TABLE compensation.incentive_payout IS 'What a bonus program has paid each producer so far.';
CREATE TABLE compensation.incentive_exception (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  program_id uuid NOT NULL REFERENCES compensation.incentive_program,
  party_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN ('LEAVE_OUT', 'LEVEL', 'AMOUNT')),
  value text NOT NULL DEFAULT '',
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'APPROVED', 'DECLINED')),
  asked_by uuid NOT NULL REFERENCES identity.app_user,
  decided_by uuid REFERENCES identity.app_user,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decided_by IS DISTINCT FROM asked_by)
);
CREATE UNIQUE INDEX one_exception ON compensation.incentive_exception (tenant_id, program_id, party_id)
  WHERE status <> 'DECLINED';
COMMENT ON TABLE compensation.incentive_exception IS 'A result a person asked to change, and the second person who agreed.';

-- Rates by age and face amount ------------------------------------------------------------------
ALTER TABLE compensation.commission_rate
  ADD COLUMN age_from int, ADD COLUMN age_to int,
  ADD COLUMN amount_from numeric(14, 2), ADD COLUMN amount_to numeric(14, 2),
  ADD CONSTRAINT rate_age CHECK ((age_from IS NULL) = (age_to IS NULL) AND age_from <= age_to),
  ADD CONSTRAINT rate_amount CHECK ((amount_from IS NULL) = (amount_to IS NULL) AND amount_from <= amount_to);
ALTER TABLE sales.policy ADD COLUMN insured_age int, ADD COLUMN face_amount numeric(14, 2);

-- Legal entities --------------------------------------------------------------------------------
CREATE TABLE catalog.legal_entity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  code text NOT NULL,
  name text NOT NULL,
  naic text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, code)
);
COMMENT ON TABLE catalog.legal_entity IS 'An insurance company of the carrier. A state appoints a producer to one company at a time.';
ALTER TABLE catalog.product ADD COLUMN entity_id uuid REFERENCES catalog.legal_entity;
ALTER TABLE producer.appointment ADD COLUMN entity_id uuid REFERENCES catalog.legal_entity;
ALTER TABLE producer.appointment_filing ADD COLUMN entity_id uuid REFERENCES catalog.legal_entity;
DROP INDEX producer.one_open_filing;
CREATE UNIQUE INDEX one_open_filing ON producer.appointment_filing
  (tenant_id, party_id, action, state, line_of_authority, entity_id) NULLS NOT DISTINCT
  WHERE status IN ('DRAFT', 'SUBMITTED', 'REJECTED');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payout.pay_split', 'payout.payment_part', 'compensation.incentive_payout',
    'compensation.incentive_exception', 'catalog.legal_entity'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
