-- The key a carrier adds on screen to use a language model.
CREATE TABLE identity.ai_connection (
  tenant_id uuid PRIMARY KEY REFERENCES identity.tenant,
  -- Sealed with FILE_KEY. It is never sent back to a browser.
  api_key bytea NOT NULL,
  key_ending text NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  -- What went wrong the last time it was used, and empty once it works again.
  problem text NOT NULL DEFAULT '',
  problem_at timestamptz
);
COMMENT ON TABLE identity.ai_connection IS 'The carrier''s own key for a language model. Without a row, built-in rules do the work.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identity.ai_connection'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
