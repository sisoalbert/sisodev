-- Chat reminders (docs/agents.md, docs/automations.md). An AI agent can create reminders in its
-- chat; the every-minute cron posts them into that chat as the agent instead of emailing them.
-- Existing reminders stay email reminders in UTC, so their behaviour does not change.
ALTER TABLE reminders ADD COLUMN delivery TEXT NOT NULL DEFAULT 'email'
  CHECK (delivery IN ('email', 'chat'));
-- Set only for chat reminders: the chat to post into and the agent that posts.
ALTER TABLE reminders ADD COLUMN conversation_id TEXT
  REFERENCES conversations(id) ON DELETE CASCADE;
ALTER TABLE reminders ADD COLUMN agent_user_id TEXT
  REFERENCES users(id) ON DELETE CASCADE;
-- IANA time zone repeats keep their local time in (e.g. 'Africa/Johannesburg').
ALTER TABLE reminders ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';

CREATE INDEX IF NOT EXISTS idx_reminders_agent ON reminders(agent_user_id, remind_at);

-- The user's IANA time zone, sent by the app from the device. Agents read it to schedule
-- reminders in local time; NULL means unknown (treated as UTC).
ALTER TABLE users ADD COLUMN timezone TEXT;
