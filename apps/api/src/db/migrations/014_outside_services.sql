-- FIX-13: how each outside service is doing. One service answers for every carrier here, so there is no tenant.
CREATE TABLE service.outside_service (
  key text PRIMARY KEY,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  last_problem text NOT NULL DEFAULT '',
  failures_in_a_row int NOT NULL DEFAULT 0
);
COMMENT ON TABLE service.outside_service IS 'When each outside service last answered and what went wrong. Holds no carrier data.';
GRANT SELECT ON service.outside_service TO pmc_app;

-- An email that could not be sent is kept and tried again. It is never shown as sent.
ALTER TABLE service.message ADD COLUMN status text NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT', 'WAITING'));
ALTER TABLE service.message ADD COLUMN tries int NOT NULL DEFAULT 1;

-- Sent without an answer in time: the state may have it, so only a person sends it again.
ALTER TABLE producer.appointment_filing ADD COLUMN unsure boolean NOT NULL DEFAULT false;
ALTER TABLE producer.education_credit ADD COLUMN source text NOT NULL DEFAULT '';
