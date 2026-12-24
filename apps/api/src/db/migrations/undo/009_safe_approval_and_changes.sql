-- Takes back 009. It stops if a book was moved or a contract ended, because pay depends on those rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales.policy_transfer) OR EXISTS (SELECT 1 FROM producer.party WHERE ended_on IS NOT NULL) THEN
    RAISE EXCEPTION 'Moved policies or ended contracts exist. Undoing this would change who is paid.';
  END IF;
END $$;
DROP VIEW sales.policy_holder;
DROP TABLE identity.password_reset, config.saved_view, sales.policy_transfer, compensation.recovery_request,
  compensation.level, producer.onboarding_disclosure, producer.selling_authority;
ALTER TABLE identity.app_user DROP COLUMN failed_tries, DROP COLUMN locked_until, DROP COLUMN second_step,
  DROP COLUMN second_step_on, DROP COLUMN second_step_last;
ALTER TABLE compensation.advance_account DROP COLUMN per_run;
ALTER TABLE catalog.product DROP COLUMN advance_months;
ALTER TABLE compensation.commission_plan DROP COLUMN advance_cap;
ALTER TABLE producer.contract DROP COLUMN advance_cap, DROP COLUMN advance_cap_months;
ALTER TABLE producer.credential_check DROP COLUMN notice_on;
ALTER TABLE producer.document DROP COLUMN reading;
ALTER TABLE producer.invitation DROP COLUMN terms, DROP COLUMN agency_id;
ALTER TABLE producer.onboarding_case DROP COLUMN principal_name, DROP COLUMN principal_npn, DROP COLUMN found,
  DROP COLUMN details_at, DROP COLUMN terms, DROP COLUMN resume_hash, DROP COLUMN corrections;
ALTER TABLE producer.party DROP COLUMN ended_on, DROP COLUMN ended_reason, DROP COLUMN ended_for_cause, DROP COLUMN renewals_end_on,
  DROP COLUMN mailing_address;
