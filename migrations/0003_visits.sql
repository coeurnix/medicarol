-- Visits started per network per day (client = 'ip:' + the daily salted hash of the IP address), to limit how
-- many Turnstile-verified visits one address can start. Counters only.
ALTER TABLE usage_daily ADD COLUMN visits INTEGER NOT NULL DEFAULT 0;
