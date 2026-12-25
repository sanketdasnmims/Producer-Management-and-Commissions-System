-- FIX-50: a restricted task goes only to people who may open sensitive records.
ALTER TABLE service.work_item ADD COLUMN restricted boolean NOT NULL DEFAULT false;
UPDATE service.work_item w SET restricted = true
WHERE w.type = 'COMPLIANCE_REVIEW'
   OR (w.type = 'DOCUMENT' AND EXISTS (SELECT 1 FROM producer.document d WHERE d.id = w.subject_id AND d.sensitive));
UPDATE service.work_item w SET assignee_id = (
  SELECT u.id FROM identity.app_user u WHERE u.tenant_id = w.tenant_id AND u.role = 'OPERATIONS' AND u.sees_sensitive
  ORDER BY u.name LIMIT 1)
WHERE w.restricted AND w.status = 'OPEN'
  AND NOT EXISTS (SELECT 1 FROM identity.app_user u WHERE u.id = w.assignee_id AND u.sees_sensitive);

-- FIX-48: a signature in another name waits for a person.
ALTER TABLE producer.onboarding_case ADD COLUMN signature_note text;
ALTER TABLE producer.onboarding_case ADD COLUMN signature_review text NOT NULL DEFAULT 'NONE'
  CHECK (signature_review IN ('NONE', 'WAITING', 'ACCEPTED'));
-- Only the newest signed contract of each producer counts.
UPDATE producer.document d SET status = 'REPLACED'
WHERE d.kind = 'SIGNED_CONTRACT' AND d.status = 'ACCEPTED' AND EXISTS (
  SELECT 1 FROM producer.document n WHERE n.party_id = d.party_id AND n.kind = d.kind AND n.status = 'ACCEPTED'
    AND n.uploaded_at > d.uploaded_at);
