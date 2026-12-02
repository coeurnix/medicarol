-- Transcript emails sent per visit per day (and in total, client = '*'), to keep the email feature from being used
-- to send mail in bulk. Counters only: no addresses or content.
ALTER TABLE usage_daily ADD COLUMN emails INTEGER NOT NULL DEFAULT 0;
