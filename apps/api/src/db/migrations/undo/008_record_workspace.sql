-- Takes back 008. Files, notes, messages, scenarios and filings are deleted with their tables.
-- It stops if an event was repaired or an advance written off, because pay depends on those rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sales.premium_event WHERE corrects_event_id IS NOT NULL OR status IN ('CORRECTED', 'DISMISSED'))
     OR EXISTS (SELECT 1 FROM payout.journal_entry WHERE run_id IS NULL) THEN
    RAISE EXCEPTION 'Repaired events or write-offs exist. Undoing this would lose accounting records.';
  END IF;
END $$;
DROP TABLE config.job_run, config.saved_report, compensation.scenario, service.message, service.note,
  producer.payment_method, producer.invitation, producer.education_credit, producer.document,
  producer.appointment_filing, producer.simulated_registry, identity.api_key;
ALTER TABLE payout.journal_entry DROP COLUMN posted_on, DROP COLUMN memo, ALTER COLUMN run_id SET NOT NULL;
ALTER TABLE sales.premium_event DROP COLUMN resolved_by, DROP COLUMN resolved_at, DROP COLUMN resolution,
  DROP COLUMN corrects_event_id, DROP CONSTRAINT premium_event_status_check;
ALTER TABLE sales.premium_event ADD CONSTRAINT premium_event_status_check CHECK (status IN ('POSTED', 'SUSPENSE'));
ALTER TABLE producer.onboarding_case DROP COLUMN owner_id, DROP COLUMN source, DROP COLUMN submitted_at,
  DROP COLUMN decided_at, DROP COLUMN decision_reason;
ALTER TABLE catalog.state_rule DROP COLUMN appointment_fee, DROP COLUMN renewal_fee,
  DROP COLUMN education_hours, DROP COLUMN education_months;
ALTER TABLE producer.appointment DROP COLUMN renews_on;
ALTER TABLE producer.party DROP COLUMN phone, DROP COLUMN address_line, DROP COLUMN city,
  DROP COLUMN postal_code, DROP COLUMN contact_by, DROP COLUMN synced_at, DROP COLUMN sync_source,
  DROP COLUMN sync_problem, DROP COLUMN pay_hold_reason;
ALTER TABLE identity.app_user DROP COLUMN sees_sensitive;
