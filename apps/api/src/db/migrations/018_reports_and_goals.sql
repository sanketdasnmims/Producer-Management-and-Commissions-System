-- FIX-37: reports people build, with who sees them and when they are sent.
ALTER TABLE config.saved_report ADD COLUMN owner_id uuid REFERENCES identity.app_user ON DELETE SET NULL;
ALTER TABLE config.saved_report ADD COLUMN layout jsonb;
ALTER TABLE config.saved_report ADD COLUMN period text NOT NULL DEFAULT 'DATES' CHECK (period IN
  ('DATES', 'LAST_12_MONTHS', 'THIS_YEAR', 'LAST_YEAR', 'THIS_MONTH', 'LAST_MONTH'));
ALTER TABLE config.saved_report ADD COLUMN shared boolean NOT NULL DEFAULT true;
ALTER TABLE config.saved_report ADD COLUMN schedule text NOT NULL DEFAULT 'NONE' CHECK (schedule IN ('NONE', 'WEEKLY', 'MONTHLY'));
ALTER TABLE config.saved_report ADD COLUMN send_to uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE config.saved_report ADD COLUMN last_sent_on date;
COMMENT ON TABLE config.saved_report IS 'A report with its columns, filters and chart, who sees it, and when it is sent.';

CREATE TABLE config.dashboard (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  owner_id uuid REFERENCES identity.app_user ON DELETE SET NULL,
  shared boolean NOT NULL DEFAULT true,
  tiles jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE config.dashboard IS 'Saved reports shown together on one page, in the order someone chose.';

-- FIX-44: what a producer wants to reach in a year.
CREATE TABLE producer.goal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  year int NOT NULL,
  measure text NOT NULL CHECK (measure IN ('PREMIUM', 'POLICY_COUNT')),
  target numeric(14, 2) NOT NULL CHECK (target > 0),
  set_by text NOT NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (party_id, year, measure)
);
COMMENT ON TABLE producer.goal IS 'What a producer wants to sell in a year. It is optional and changes no pay.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['config.dashboard', 'producer.goal'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
