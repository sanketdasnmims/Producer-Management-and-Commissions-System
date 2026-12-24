CREATE TABLE service.dispute (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigserial,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  party_id uuid NOT NULL REFERENCES producer.party,
  line_id uuid REFERENCES compensation.commission_line,
  status text NOT NULL CHECK (status IN ('ANSWERED', 'WITH_PERSON', 'CLOSED')),
  finding text NOT NULL CHECK (finding IN ('PAY_RIGHT', 'PAY_WRONG', 'NEEDS_PERSON')),
  proposed_amount numeric(14, 2),
  reopened boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE service.dispute IS 'A question about a commission line and what the recalculation found.';

CREATE TABLE service.dispute_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  dispute_id uuid NOT NULL REFERENCES service.dispute,
  author text NOT NULL CHECK (author IN ('PRODUCER', 'AI', 'PERSON')),
  author_name text NOT NULL,
  body text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE service.dispute_message IS 'The conversation: producer, assistant and operations.';

CREATE TABLE service.work_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  type text NOT NULL,
  title text NOT NULL,
  detail text NOT NULL,
  subject_type text NOT NULL,
  subject_id uuid NOT NULL,
  amount numeric(14, 2) NOT NULL DEFAULT 0,
  blocks_producer boolean NOT NULL DEFAULT false,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE')),
  assignee_id uuid REFERENCES identity.app_user,
  outcome text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_open_item_per_subject
  ON service.work_item (tenant_id, type, subject_id) WHERE status = 'OPEN';
COMMENT ON TABLE service.work_item IS 'The in-basket. One open item per problem.';

CREATE TABLE config.parameter (
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (tenant_id, key)
);
COMMENT ON TABLE config.parameter IS 'Limits the carrier has changed from the default.';

CREATE TABLE config.change_set (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number bigserial,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'TESTED', 'LIVE', 'UNDONE', 'DISCARDED')),
  changes jsonb NOT NULL DEFAULT '[]',
  effect jsonb,
  undo jsonb,
  by_agent boolean NOT NULL DEFAULT false,
  prompt text,
  created_by uuid NOT NULL REFERENCES identity.app_user,
  released_by uuid REFERENCES identity.app_user,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);
COMMENT ON TABLE config.change_set IS 'Configuration changes that are tested, put live and undone together.';

CREATE TABLE audit.audit_event (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  via text NOT NULL DEFAULT 'PERSON' CHECK (via IN ('PERSON', 'AGENT', 'SYSTEM')),
  action text NOT NULL,
  subject_type text NOT NULL,
  subject_id text NOT NULL,
  summary text NOT NULL,
  before jsonb,
  after jsonb
);
CREATE INDEX ON audit.audit_event (tenant_id, subject_type, subject_id);
COMMENT ON TABLE audit.audit_event IS 'History. The database refuses to change or delete it.';

CREATE TABLE config.portal_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES identity.tenant,
  number int NOT NULL,
  settings jsonb NOT NULL,
  published_by text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
COMMENT ON TABLE config.portal_version IS 'Every published version of the producer portal. The highest number is live.';

CREATE TABLE config.portal_draft (
  tenant_id uuid PRIMARY KEY REFERENCES identity.tenant,
  settings jsonb NOT NULL,
  saved_by text NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE config.portal_draft IS 'Portal changes not published yet. Producers never see these.';
