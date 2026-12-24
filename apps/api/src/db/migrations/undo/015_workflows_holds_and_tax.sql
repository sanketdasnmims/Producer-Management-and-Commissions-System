ALTER TABLE payout.payment DROP COLUMN withheld;
ALTER TABLE producer.party DROP COLUMN tax_treatment;
DROP TABLE payout.hold_rule;
DROP TABLE service.workflow_task;
DROP TABLE service.workflow_run;
DROP TABLE service.workflow;
