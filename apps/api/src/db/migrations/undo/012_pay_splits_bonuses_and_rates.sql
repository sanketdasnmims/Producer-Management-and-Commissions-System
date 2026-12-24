-- Takes back 012. It refuses once pay was divided or rates depend on age or amount, because going
-- back would lose accounting records or change what is paid.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM payout.pay_split WHERE rules <> '[]') OR EXISTS (SELECT 1 FROM compensation.incentive_payout)
    OR EXISTS (SELECT 1 FROM producer.payment_method WHERE NOT is_main)
    OR EXISTS (SELECT 1 FROM compensation.commission_rate WHERE age_from IS NOT NULL OR amount_from IS NOT NULL) THEN
    RAISE EXCEPTION 'Going back would lose accounting records';
  END IF;
END $$;
ALTER TABLE producer.appointment DROP COLUMN entity_id;
DROP INDEX producer.one_open_filing;
ALTER TABLE producer.appointment_filing DROP COLUMN entity_id;
CREATE UNIQUE INDEX one_open_filing ON producer.appointment_filing
  (tenant_id, party_id, action, state, line_of_authority) WHERE status IN ('DRAFT', 'SUBMITTED', 'REJECTED');
ALTER TABLE catalog.product DROP COLUMN entity_id;
DROP TABLE catalog.legal_entity;
ALTER TABLE sales.policy DROP COLUMN insured_age, DROP COLUMN face_amount;
ALTER TABLE compensation.commission_rate DROP COLUMN age_from, DROP COLUMN age_to,
  DROP COLUMN amount_from, DROP COLUMN amount_to;
DROP TABLE compensation.incentive_exception;
DROP TABLE compensation.incentive_payout;
ALTER TABLE compensation.incentive_program DROP COLUMN pay_schedule, DROP COLUMN final_after_days,
  DROP COLUMN filters, DROP COLUMN paid_through;
DROP TABLE payout.payment_part;
DROP TABLE payout.pay_split;
DROP INDEX producer.one_active_method;
CREATE UNIQUE INDEX one_active_method ON producer.payment_method (tenant_id, party_id) WHERE ended_at IS NULL;
ALTER TABLE producer.payment_method DROP COLUMN is_main, DROP COLUMN confirmed_by;
