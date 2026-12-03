-- Web searches (Grounding with Google Search) made by Gemini voice conversations, per visit per day and in total
-- (client = '*'), to stay within Google's free monthly quota and daily cap. Counters only: no queries.
ALTER TABLE usage_daily ADD COLUMN searches INTEGER NOT NULL DEFAULT 0;
