-- Takes back 011. Tax IDs and single sign-on settings are removed.
DROP TABLE identity.single_sign_on;
ALTER TABLE identity.app_user DROP COLUMN sso_subject;
ALTER TABLE producer.party DROP COLUMN tax_id, DROP COLUMN tax_id_last4;
ALTER TABLE producer.training_record DROP COLUMN source;
