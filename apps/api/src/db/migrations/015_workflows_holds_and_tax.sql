-- FIX-14: work a carrier sets up itself, holds of its own, and how each payee is treated for tax.
CREATE TABLE service.workflow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  -- What people are editing. It does nothing until it is tested and put live.
  draft jsonb,
  draft_by text,
  tested_at timestamptz,
  live jsonb,
  version int NOT NULL DEFAULT 0,
  is_on boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (draft IS NOT NULL OR live IS NOT NULL)
);
COMMENT ON TABLE service.workflow IS 'Steps a carrier wants done when something happens, such as an approval or a new bank account.';

CREATE TABLE service.workflow_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  workflow_id uuid NOT NULL REFERENCES service.workflow,
  party_id uuid NOT NULL REFERENCES producer.party,
  -- The steps as they were when this began, so a later change never alters work in progress.
  definition jsonb NOT NULL,
  version int NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX one_open_run ON service.workflow_run (tenant_id, workflow_id, party_id) WHERE finished_at IS NULL;
CREATE INDEX ON service.workflow_run (tenant_id, party_id);
COMMENT ON TABLE service.workflow_run IS 'One time a workflow was started for one producer.';

CREATE TABLE service.workflow_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  run_id uuid NOT NULL REFERENCES service.workflow_run ON DELETE CASCADE,
  step_key text NOT NULL,
  position int NOT NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'OPEN', 'DONE', 'SKIPPED')),
  due_on date,
  note text NOT NULL DEFAULT '',
  done_by text,
  done_at timestamptz,
  UNIQUE (run_id, step_key)
);
COMMENT ON TABLE service.workflow_task IS 'One step of a running workflow: waiting, open, done, or not needed and why.';

CREATE TABLE payout.hold_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('AMOUNT_OVER', 'NEW_PRODUCER', 'NO_W9', 'OWES_OVER', 'HOME_STATE')),
  value numeric(14, 2),
  states text[] NOT NULL DEFAULT '{}',
  levels text[] NOT NULL DEFAULT '{}',
  -- Shown to staff and to the producer, so it says what to do.
  reason text NOT NULL,
  is_on boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code)
);
COMMENT ON TABLE payout.hold_rule IS 'When a payment waits, by the carrier''s own rules. Checked each time a run is prepared.';

ALTER TABLE producer.party ADD COLUMN tax_treatment text NOT NULL DEFAULT 'REPORTED'
  CHECK (tax_treatment IN ('REPORTED', 'NOT_REPORTED', 'WITHHELD'));
-- Paid stays the amount that settles the balance. Withheld is the part of it that goes to the tax authority.
ALTER TABLE payout.payment ADD COLUMN withheld numeric(14, 2) NOT NULL DEFAULT 0
  CHECK (withheld >= 0 AND withheld <= paid);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service.workflow', 'service.workflow_run', 'service.workflow_task', 'payout.hold_rule'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
