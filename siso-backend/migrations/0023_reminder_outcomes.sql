-- Whether the owner did what a reminder was about (docs/automations.md, "Done or not").
-- `status` still says whether it was sent; `outcome` says what came of the latest time it was:
--   NULL      not asked yet (never sent, or rescheduled since)
--   'waiting' sent, no answer yet
--   'done'    the owner said they did it
--   'missed'  the follow-ups ran out without an answer
ALTER TABLE reminders ADD COLUMN outcome TEXT CHECK (outcome IN ('waiting', 'done', 'missed'));
ALTER TABLE reminders ADD COLUMN outcome_at TEXT;
-- When the agent asks again (chat reminders only), and how often it has asked since the owner's
-- last answer.
ALTER TABLE reminders ADD COLUMN follow_up_at TEXT;
ALTER TABLE reminders ADD COLUMN follow_ups INTEGER NOT NULL DEFAULT 0;
-- Earlier times of a repeating reminder; the latest one is in `outcome`.
ALTER TABLE reminders ADD COLUMN done_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reminders ADD COLUMN missed_count INTEGER NOT NULL DEFAULT 0;

-- Reminders the app already listed under "Done" stay there, so nobody is asked about old ones.
UPDATE reminders SET outcome = 'done', outcome_at = last_sent_at WHERE status = 'sent';

-- The every-minute cron only scans reminders with a follow-up planned.
CREATE INDEX IF NOT EXISTS idx_reminders_follow_up ON reminders(follow_up_at)
  WHERE follow_up_at IS NOT NULL;
