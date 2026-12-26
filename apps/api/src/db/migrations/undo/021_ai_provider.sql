-- A DeepSeek or Qwen key cannot be used without its provider, so it goes too.
DELETE FROM identity.ai_connection WHERE provider <> 'CLAUDE';
ALTER TABLE identity.ai_connection DROP COLUMN provider, DROP COLUMN model, DROP COLUMN region, DROP COLUMN workspace;
