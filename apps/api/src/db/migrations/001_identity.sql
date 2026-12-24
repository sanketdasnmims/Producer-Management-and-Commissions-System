-- Tables are grouped into schemas by business area. docs/DATA_MODEL.md draws them.
CREATE SCHEMA identity;
CREATE SCHEMA producer;
CREATE SCHEMA catalog;
CREATE SCHEMA compensation;
CREATE SCHEMA sales;
CREATE SCHEMA payout;
CREATE SCHEMA service;
CREATE SCHEMA config;
CREATE SCHEMA audit;
CREATE SCHEMA reporting;

CREATE TABLE identity.tenant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  brand_color text NOT NULL DEFAULT '#0b6b3a',
  uses_sample_data boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE identity.tenant IS 'An insurance carrier. Every other business row belongs to one.';
