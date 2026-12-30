-- How a reminder reaches its owner (docs/automations.md, "Notification types"). Only used when
-- `delivery` is 'email' (the reminder was made in the Automations tab); chat reminders ignore it.
--   'all'    email and push, what every reminder did before this column existed
--   'push'   push notification only
--   'alarm'  the phone rings like an alarm clock
--   'email'  email only
ALTER TABLE reminders ADD COLUMN notify TEXT NOT NULL DEFAULT 'all'
  CHECK (notify IN ('all', 'push', 'alarm', 'email'));
-- The signed-in phone that has the alarm set in its system. While it is NULL nothing would ring,
-- so the cron sends a push instead. Signing out deletes the session, which clears this too.
ALTER TABLE reminders ADD COLUMN alarm_session_id TEXT
  REFERENCES sessions(id) ON DELETE SET NULL;

-- Deleting a session looks up the reminders that point to it.
CREATE INDEX IF NOT EXISTS idx_reminders_alarm_session ON reminders(alarm_session_id)
  WHERE alarm_session_id IS NOT NULL;
