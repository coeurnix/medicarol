-- Application tables (not replaced by data releases).
-- usage_daily holds only counters per day and per pseudonymous client hash (rotates daily). No personal data.
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  client TEXT NOT NULL,          -- '*' = whole service
  tokens INTEGER NOT NULL DEFAULT 0,
  voice_seconds INTEGER NOT NULL DEFAULT 0,
  speech_chars INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, client)
);
