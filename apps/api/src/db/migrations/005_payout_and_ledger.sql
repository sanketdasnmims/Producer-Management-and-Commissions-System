CREATE TABLE payout.commission_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  frequency text NOT NULL,
  period_end date NOT NULL,
  status text NOT NULL CHECK (status IN ('PREPARED', 'APPROVED', 'PAID')),
  prepared_by uuid NOT NULL REFERENCES identity.app_user,
  approved_by uuid REFERENCES identity.app_user,
  paid_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, frequency, period_end),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by)
);
COMMENT ON TABLE payout.commission_run IS 'One payment run. The person who approves it cannot be the one who prepared it.';

CREATE TABLE compensation.commission_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  policy_id uuid REFERENCES sales.policy,
  event_id uuid REFERENCES sales.premium_event,
  seller_id uuid REFERENCES producer.party,
  kind text NOT NULL CHECK (kind IN
    ('COMMISSION', 'OVERRIDE', 'ADVANCE', 'RECOVERY', 'CHARGEBACK', 'ADJUSTMENT', 'BONUS')),
  status text NOT NULL CHECK (status IN ('READY', 'HELD', 'CANCELLED')),
  amount numeric(14, 2) NOT NULL,
  basis_amount numeric(14, 2) NOT NULL DEFAULT 0,
  rate numeric(12, 4) NOT NULL DEFAULT 0,
  plan_code text,
  hold_reason text,
  trace jsonb NOT NULL DEFAULT '[]',
  corrects_id uuid REFERENCES compensation.commission_line,
  run_id uuid REFERENCES payout.commission_run,
  earned_on date NOT NULL
);
CREATE INDEX ON compensation.commission_line (tenant_id, party_id, run_id);
CREATE INDEX ON compensation.commission_line (tenant_id, event_id);
CREATE INDEX ON compensation.commission_line (tenant_id, policy_id);
COMMENT ON TABLE compensation.commission_line IS 'The ledger. One row per amount earned, repaid or corrected, with the steps behind it. Amounts never change.';

CREATE TABLE compensation.advance_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  policy_id uuid NOT NULL REFERENCES sales.policy,
  party_id uuid NOT NULL REFERENCES producer.party,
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
COMMENT ON TABLE compensation.advance_account IS 'Commission paid early on a policy, and how much of it is still owed.';

CREATE TABLE payout.payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  run_id uuid NOT NULL REFERENCES payout.commission_run ON DELETE CASCADE,
  party_id uuid NOT NULL REFERENCES producer.party,
  opening_balance numeric(14, 2) NOT NULL,
  activity numeric(14, 2) NOT NULL,
  paid numeric(14, 2) NOT NULL CHECK (paid >= 0),
  closing_balance numeric(14, 2) NOT NULL,
  hold_reason text,
  unusual text,
  UNIQUE (run_id, party_id),
  CHECK (opening_balance + activity - paid = closing_balance)
);
COMMENT ON TABLE payout.payment IS 'What one producer is paid in a run, and any balance carried forward.';

CREATE TABLE payout.journal_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  run_id uuid NOT NULL REFERENCES payout.commission_run,
  account text NOT NULL,
  debit numeric(14, 2) NOT NULL DEFAULT 0,
  credit numeric(14, 2) NOT NULL DEFAULT 0
);
COMMENT ON TABLE payout.journal_entry IS 'The balanced ledger entries for a paid run.';
