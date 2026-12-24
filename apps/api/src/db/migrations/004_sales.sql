CREATE TABLE sales.policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  number text NOT NULL,
  product_id uuid NOT NULL REFERENCES catalog.product,
  state text NOT NULL,
  customer text NOT NULL,
  status text NOT NULL CHECK (status IN ('PENDING', 'IN_FORCE', 'ENDED')),
  sale_date date NOT NULL,
  effective_on date NOT NULL,
  term_ends_on date NOT NULL,
  ended_on date,
  end_reason text,
  annual_premium numeric(14, 2) NOT NULL,
  monthly_premium numeric(14, 2) NOT NULL,
  target_premium numeric(14, 2),
  UNIQUE (tenant_id, number)
);
COMMENT ON TABLE sales.policy IS 'A policy sold, with its premium and dates.';

CREATE TABLE sales.policy_seller (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  policy_id uuid NOT NULL REFERENCES sales.policy,
  party_id uuid NOT NULL REFERENCES producer.party,
  plan_code text NOT NULL,
  premium_pct numeric(7, 4) NOT NULL CHECK (premium_pct > 0 AND premium_pct <= 100),
  credit_pct numeric(7, 4) NOT NULL,
  ineligible_because text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (policy_id, party_id),
  FOREIGN KEY (tenant_id, plan_code) REFERENCES compensation.commission_plan (tenant_id, code)
);
CREATE INDEX ON sales.policy_seller (tenant_id, party_id);
COMMENT ON TABLE sales.policy_seller IS 'Who sold it, their share, and the plan that pays them. Shares total 100.';

CREATE TABLE sales.premium_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  source_event_id text NOT NULL,
  policy_id uuid REFERENCES sales.policy,
  policy_number text NOT NULL,
  kind text NOT NULL,
  amount numeric(14, 2) NOT NULL,
  event_date date NOT NULL,
  reason text,
  status text NOT NULL CHECK (status IN ('POSTED', 'SUSPENSE')),
  UNIQUE (tenant_id, source_event_id)
);
CREATE INDEX ON sales.premium_event (tenant_id, policy_id, seq);
COMMENT ON TABLE sales.premium_event IS 'Something that can pay: issued, premium collected, employees enrolled, account value, or ended.';
