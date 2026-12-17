-- Where and how each account was created, from Cloudflare's request data (`request.cf`) and the
-- User-Agent. Coarse location only: the raw IP address is never stored here. NULL for accounts
-- created before this migration.
ALTER TABLE users ADD COLUMN signup_country TEXT;
ALTER TABLE users ADD COLUMN signup_city TEXT;
ALTER TABLE users ADD COLUMN signup_platform TEXT;
ALTER TABLE users ADD COLUMN signup_network TEXT;

-- Security-relevant account events (sign-up, sign-in, failed sign-in, sign-out, password reset,
-- account deletion), written by lib/audit.ts. Deliberately low volume so it fits the D1 write
-- budget; high-volume product activity does not belong here. Rows older than 90 days are
-- pruned by the hourly run of the scheduled handler.
--
-- user_id has no foreign key on purpose: the `account_deleted` row outlives the user. It is NULL
-- for a failed sign-in to an email that has no account (the email itself is never stored).
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  event TEXT NOT NULL,
  method TEXT,
  country TEXT,
  city TEXT,
  platform TEXT,
  network TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_user ON audit_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at);
