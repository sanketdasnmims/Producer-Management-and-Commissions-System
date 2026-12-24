-- Takes back 010. Pictures of signatures are kept as other files.
UPDATE producer.document SET kind = 'OTHER' WHERE kind = 'SIGNATURE';
ALTER TABLE producer.document DROP CONSTRAINT document_kind_check;
ALTER TABLE producer.document ADD CONSTRAINT document_kind_check CHECK (kind IN
  ('INSURANCE', 'W9', 'VOIDED_CHECK', 'SIGNED_CONTRACT', 'TRAINING', 'BACKGROUND', 'OTHER'));
ALTER TABLE producer.onboarding_case DROP COLUMN signature_kind, DROP COLUMN initials,
  DROP COLUMN invited_name, DROP COLUMN name_confirmed_at;
