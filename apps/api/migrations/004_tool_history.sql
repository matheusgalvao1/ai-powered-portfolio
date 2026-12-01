-- Tool calls and their results join the transcript. An assistant row carries
-- the calls it made as JSON; a tool row carries the id of the call it answers.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS tool_calls TEXT,
  ADD COLUMN IF NOT EXISTS tool_call_id TEXT,
  ADD COLUMN IF NOT EXISTS tool_name TEXT;

ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_role_check;
ALTER TABLE messages
  ADD CONSTRAINT messages_role_check
  CHECK (role IN ('user', 'assistant', 'summary', 'tool'));

-- One result per tool call. Two requests answering the same call cannot both
-- be stored, which would make the history invalid for the provider.
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_tool_result
  ON messages (session_id, tool_call_id)
  WHERE role = 'tool';
