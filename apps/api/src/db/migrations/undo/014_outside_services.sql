ALTER TABLE producer.education_credit DROP COLUMN source;
ALTER TABLE producer.appointment_filing DROP COLUMN unsure;
ALTER TABLE service.message DROP COLUMN tries;
ALTER TABLE service.message DROP COLUMN status;
DROP TABLE service.outside_service;
