-- Sign-in with the carrier's own identity provider, tax IDs, and training confirmed by its provider.
-- undo/011_single_sign_on_and_application.sql takes it back.
CREATE TABLE identity.single_sign_on (
  tenant_id uuid PRIMARY KEY REFERENCES identity.tenant,
  label text NOT NULL,
  issuer text NOT NULL,
  client_id text NOT NULL,
  -- Sealed with FILE_KEY.
  client_secret bytea NOT NULL,
  required_for_operations boolean NOT NULL DEFAULT true,
  is_on boolean NOT NULL DEFAULT false,
  tested_at timestamptz,
  tested_by text NOT NULL DEFAULT '',
  CHECK (NOT is_on OR tested_at IS NOT NULL)
);
COMMENT ON TABLE identity.single_sign_on IS 'How a carrier''s own people sign in with their work account, by OpenID Connect.';
ALTER TABLE identity.app_user ADD COLUMN sso_subject text;
ALTER TABLE producer.party ADD COLUMN tax_id bytea, ADD COLUMN tax_id_last4 text;
ALTER TABLE producer.training_record ADD COLUMN source text NOT NULL DEFAULT '';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['identity.single_sign_on'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_only ON %s
      USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
      WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format('ALTER TABLE %s ALTER COLUMN tenant_id
      SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO pmc_app', t);
  END LOOP;
END $$;
