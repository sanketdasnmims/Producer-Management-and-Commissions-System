CREATE TABLE catalog.product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  code text NOT NULL,
  name text NOT NULL,
  product_line text NOT NULL CHECK (product_line IN ('PC', 'LIFE', 'ANNUITY', 'GROUP')),
  line_of_authority text NOT NULL,
  term_months int NOT NULL DEFAULT 12,
  chargeback_rule jsonb NOT NULL,
  UNIQUE (tenant_id, code)
);
COMMENT ON TABLE catalog.product IS 'What the carrier sells, and what happens to commission when a policy ends early.';

CREATE TABLE catalog.state_rule (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  state text NOT NULL,
  appointment_rule text NOT NULL CHECK (appointment_rule IN ('BEFORE_SALE', 'FIRST_BUSINESS', 'NONE')),
  filing_days int NOT NULL DEFAULT 15,
  PRIMARY KEY (tenant_id, state)
);
COMMENT ON TABLE catalog.state_rule IS 'When each state needs an appointment, and the days allowed to file.';

CREATE TABLE catalog.training_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  product_line text NOT NULL,
  state text,
  course text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (tenant_id, product_line, state, course)
);
COMMENT ON TABLE catalog.training_rule IS 'Courses needed before selling a line, in one state or all.';

CREATE TABLE catalog.compensation_limit (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  product_line text NOT NULL,
  state text NOT NULL,
  limit_pct numeric(7, 4) NOT NULL,
  PRIMARY KEY (tenant_id, product_line, state)
);
COMMENT ON TABLE catalog.compensation_limit IS 'The most that may be paid on a sale, where law or the product sets it.';

CREATE TABLE compensation.commission_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  code text NOT NULL,
  name text NOT NULL,
  method text NOT NULL,
  basis text NOT NULL,
  bands jsonb NOT NULL DEFAULT '[]',
  excess_rate_pct numeric(9, 4),
  renewal_hierarchy text NOT NULL DEFAULT 'AT_ISSUE',
  UNIQUE (tenant_id, code)
);
COMMENT ON TABLE compensation.commission_plan IS 'How a commission is worked out: the method, what it is paid on, and any tiers.';

CREATE TABLE compensation.commission_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  plan_code text NOT NULL,
  product_code text,
  state text,
  level text NOT NULL,
  year_from int NOT NULL,
  year_to int NOT NULL,
  value numeric(12, 4) NOT NULL CHECK (value >= 0),
  effective_from date NOT NULL,
  effective_to date,
  CHECK (year_from <= year_to),
  FOREIGN KEY (tenant_id, plan_code) REFERENCES compensation.commission_plan (tenant_id, code),
  FOREIGN KEY (tenant_id, product_code) REFERENCES catalog.product (tenant_id, code)
);
CREATE INDEX ON compensation.commission_rate (tenant_id, plan_code);
COMMENT ON TABLE compensation.commission_rate IS 'Rates by plan, level, state, product and policy year, with start and end dates.';

CREATE TABLE compensation.plan_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  product_line text NOT NULL CHECK (product_line IN ('PC', 'LIFE', 'ANNUITY', 'GROUP')),
  plan_code text NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  FOREIGN KEY (tenant_id, plan_code) REFERENCES compensation.commission_plan (tenant_id, code)
);
CREATE INDEX ON compensation.plan_assignment (tenant_id, party_id);
COMMENT ON TABLE compensation.plan_assignment IS 'The plan that pays a producer for a product line, by date. A sale can name another.';

CREATE TABLE compensation.incentive_program (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  name text NOT NULL,
  product_line text,
  period_start date NOT NULL,
  period_end date NOT NULL,
  levels jsonb NOT NULL,
  finalized_on date
);
COMMENT ON TABLE compensation.incentive_program IS 'Bonus programs with levels and the targets for each.';
