-- How a contract was signed, and whether the name on an invitation fits the license record.
-- undo/010_signing_and_names.sql takes it back.
ALTER TABLE producer.onboarding_case
  ADD COLUMN signature_kind text CHECK (signature_kind IN ('TYPED', 'DRAWN', 'IMAGE')),
  ADD COLUMN initials text,
  ADD COLUMN invited_name text NOT NULL DEFAULT '',
  -- Set when the applicant says the license record is theirs although the names differ.
  ADD COLUMN name_confirmed_at timestamptz;
ALTER TABLE producer.document DROP CONSTRAINT document_kind_check;
ALTER TABLE producer.document ADD CONSTRAINT document_kind_check CHECK (kind IN
  ('INSURANCE', 'W9', 'VOIDED_CHECK', 'SIGNED_CONTRACT', 'SIGNATURE', 'TRAINING', 'BACKGROUND', 'OTHER'));
