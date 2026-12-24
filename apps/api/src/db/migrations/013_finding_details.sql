-- What a screening company found, item by item. undo/013_finding_details.sql takes it back.
ALTER TABLE producer.credential_check ADD COLUMN findings jsonb NOT NULL DEFAULT '[]';
