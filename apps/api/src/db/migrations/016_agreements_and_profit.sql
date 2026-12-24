-- FIX-28: vesting, loans and draws. FIX-27: pay that depends on profit.
ALTER TABLE producer.contract ADD COLUMN vesting jsonb;
ALTER TABLE producer.contract ADD COLUMN vesting_lost_for_cause boolean NOT NULL DEFAULT true;
-- Worked out on the day a contract ends, and then fixed.
ALTER TABLE producer.party ADD COLUMN vested_pct numeric(5, 2) CHECK (vested_pct BETWEEN 0 AND 100);

CREATE TABLE compensation.pay_agreement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN ('LOAN', 'DRAW')),
  -- The amount lent. A draw has none.
  amount numeric(14, 2) CHECK (amount > 0),
  per_run numeric(14, 2) NOT NULL CHECK (per_run > 0),
  recoverable boolean NOT NULL DEFAULT true,
  most_owed numeric(14, 2) CHECK (most_owed > 0),
  starts_on date NOT NULL,
  ends_on date,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'ACTIVE', 'DECLINED')),
  asked_by uuid NOT NULL REFERENCES identity.app_user,
  asked_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES identity.app_user,
  CHECK ((kind = 'LOAN') = (amount IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM asked_by)
);
CREATE INDEX ON compensation.pay_agreement (tenant_id, party_id);
COMMENT ON TABLE compensation.pay_agreement IS 'A loan to a producer, or a guaranteed amount for each payment. What is owed is the sum of its lines.';

ALTER TABLE compensation.commission_line ADD COLUMN agreement_id uuid REFERENCES compensation.pay_agreement;
CREATE INDEX ON compensation.commission_line (tenant_id, agreement_id) WHERE agreement_id IS NOT NULL;
ALTER TABLE compensation.commission_line DROP CONSTRAINT commission_line_kind_check;
ALTER TABLE compensation.commission_line ADD CONSTRAINT commission_line_kind_check CHECK (kind IN
  ('COMMISSION', 'OVERRIDE', 'ADVANCE', 'RECOVERY', 'CHARGEBACK', 'ADJUSTMENT', 'BONUS',
   'LOAN', 'LOAN_REPAID', 'DRAW', 'DRAW_REPAID', 'TOP_UP'));

CREATE TABLE compensation.profit_program (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  rules jsonb NOT NULL,
  CHECK (period_end > period_start)
);
COMMENT ON TABLE compensation.profit_program IS 'Contingent commission or a share of profit for agencies, for one period.';

CREATE TABLE compensation.profit_result (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  program_id uuid NOT NULL REFERENCES compensation.profit_program,
  party_id uuid NOT NULL REFERENCES producer.party,
  earned_premium numeric(14, 2) NOT NULL CHECK (earned_premium >= 0),
  prior_premium numeric(14, 2) NOT NULL DEFAULT 0 CHECK (prior_premium >= 0),
  incurred_losses numeric(14, 2) NOT NULL CHECK (incurred_losses >= 0),
  carried_loss numeric(14, 2) NOT NULL DEFAULT 0 CHECK (carried_loss >= 0),
  entered_by uuid NOT NULL REFERENCES identity.app_user,
  entered_at timestamptz NOT NULL DEFAULT now(),
  line_id uuid REFERENCES compensation.commission_line,
  approved_by uuid REFERENCES identity.app_user,
  UNIQUE (program_id, party_id),
  CHECK (approved_by IS DISTINCT FROM entered_by)
);
COMMENT ON TABLE compensation.profit_result IS 'Premium and losses of one agency in a profit program. Once paid it never changes.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compensation.pay_agreement', 'compensation.profit_program', 'compensation.profit_result'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
