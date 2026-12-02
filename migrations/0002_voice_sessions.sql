-- Voice conversations in progress, to limit how many one visitor can hold open at once. No content, no IP:
-- the client column is the same daily, salted hash used for budgets. Rows older than two weeks are deleted daily.
CREATE TABLE IF NOT EXISTS voice_sessions (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  started INTEGER NOT NULL,
  ended INTEGER
);
CREATE INDEX IF NOT EXISTS voice_sessions_client ON voice_sessions (client, started);
