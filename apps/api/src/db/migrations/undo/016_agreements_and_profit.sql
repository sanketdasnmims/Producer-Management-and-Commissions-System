DROP TABLE compensation.profit_result;
DROP TABLE compensation.profit_program;
ALTER TABLE compensation.commission_line DROP CONSTRAINT commission_line_kind_check;
-- Fails when a loan or draw has been posted, because the ledger never loses a line.
ALTER TABLE compensation.commission_line ADD CONSTRAINT commission_line_kind_check CHECK (kind IN
  ('COMMISSION', 'OVERRIDE', 'ADVANCE', 'RECOVERY', 'CHARGEBACK', 'ADJUSTMENT', 'BONUS'));
ALTER TABLE compensation.commission_line DROP COLUMN agreement_id;
DROP TABLE compensation.pay_agreement;
ALTER TABLE producer.party DROP COLUMN vested_pct;
ALTER TABLE producer.contract DROP COLUMN vesting_lost_for_cause;
ALTER TABLE producer.contract DROP COLUMN vesting;
