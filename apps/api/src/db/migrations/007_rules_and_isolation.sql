-- History cannot be rewritten, by anyone (NFR-12).
CREATE FUNCTION audit.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The audit log cannot be changed';
END $$;
CREATE TRIGGER audit_is_append_only BEFORE UPDATE OR DELETE ON audit.audit_event
  FOR EACH ROW EXECUTE FUNCTION audit.refuse_change();

-- A line's amount and meaning are fixed once posted (ADR-004). Status and run may move.
CREATE FUNCTION compensation.refuse_line_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount <> OLD.amount OR NEW.party_id <> OLD.party_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'A posted line cannot be rewritten; post a correction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER line_amount_is_fixed BEFORE UPDATE ON compensation.commission_line
  FOR EACH ROW EXECUTE FUNCTION compensation.refuse_line_rewrite();

-- Ready-made views for reporting tools. They follow the reader's own rights, so carriers stay apart.
CREATE VIEW reporting.producer_earnings WITH (security_invoker = true) AS
  SELECT l.tenant_id, l.party_id, p.name AS producer, date_trunc('month', l.earned_on)::date AS month,
         d.product_line, l.kind, sum(l.amount) AS amount
  FROM compensation.commission_line l
  JOIN producer.party p ON p.id = l.party_id
  LEFT JOIN sales.policy y ON y.id = l.policy_id
  LEFT JOIN catalog.product d ON d.id = y.product_id
  WHERE l.status = 'READY'
  GROUP BY 1, 2, 3, 4, 5, 6;
COMMENT ON VIEW reporting.producer_earnings IS 'What each producer earned, by month, product line and kind.';

CREATE VIEW reporting.advance_balance WITH (security_invoker = true) AS
  SELECT a.tenant_id, a.party_id, p.name AS producer, y.number AS policy, a.advanced,
         a.repaid + a.recovered AS paid_back, a.written_off,
         a.advanced - a.repaid - a.recovered - a.written_off AS still_owed
  FROM compensation.advance_account a
  JOIN producer.party p ON p.id = a.party_id
  JOIN sales.policy y ON y.id = a.policy_id;
COMMENT ON VIEW reporting.advance_balance IS 'Commission paid early and what is still owed on each policy.';

-- Tenant isolation (ADR-003). A query outside a tenant sees nothing.
DO $$
DECLARE t record;
  areas text[] := ARRAY['identity', 'producer', 'catalog', 'compensation', 'sales', 'payout',
                        'service', 'config', 'audit', 'reporting'];
  area text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'pmc_app') THEN
    CREATE ROLE pmc_app NOLOGIN;
  END IF;
  FOREACH area IN ARRAY areas LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO pmc_app', area);
    EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA %I TO pmc_app', area);
  END LOOP;
  FOR t IN
    SELECT c.table_schema AS s, c.table_name AS n FROM information_schema.columns c
    JOIN information_schema.tables b USING (table_schema, table_name)
    WHERE c.table_schema = ANY (areas) AND c.column_name = 'tenant_id' AND b.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.s, t.n);
    EXECUTE format(
      'CREATE POLICY tenant_only ON %I.%I
         USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t.s, t.n);
    EXECUTE format(
      'ALTER TABLE %I.%I ALTER COLUMN tenant_id
         SET DEFAULT nullif(current_setting(''app.tenant_id'', true), '''')::uuid', t.s, t.n);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO pmc_app', t.s, t.n);
  END LOOP;
  GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO pmc_app;
  ALTER TABLE identity.tenant ENABLE ROW LEVEL SECURITY;
  CREATE POLICY own_tenant ON identity.tenant
    USING (id = nullif(current_setting('app.tenant_id', true), '')::uuid);
  GRANT SELECT ON identity.tenant TO pmc_app;
  REVOKE UPDATE, DELETE ON audit.audit_event FROM pmc_app;
  -- Password hashes stay out of reach of business code.
  REVOKE ALL ON identity.app_user FROM pmc_app;
  GRANT SELECT (id, tenant_id, email, name, role, party_id) ON identity.app_user TO pmc_app;
  EXECUTE format('GRANT pmc_app TO %I', current_user);
END $$;
