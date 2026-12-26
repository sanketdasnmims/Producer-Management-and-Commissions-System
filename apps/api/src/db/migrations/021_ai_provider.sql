-- A carrier can use another AI service than Claude. Keys already saved are for Claude.
ALTER TABLE identity.ai_connection
  ADD COLUMN provider text NOT NULL DEFAULT 'CLAUDE' CHECK (provider IN ('CLAUDE', 'DEEPSEEK', 'QWEN')),
  -- Empty means the model in the server's settings.
  ADD COLUMN model text NOT NULL DEFAULT '',
  -- Where the service runs, and the workspace there, for services that ask.
  ADD COLUMN region text NOT NULL DEFAULT '',
  ADD COLUMN workspace text NOT NULL DEFAULT '';
