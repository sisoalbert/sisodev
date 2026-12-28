-- Monthly AI spending limit per user (docs/agents.md, Monthly limit).
-- NULL means the default in src/lib/ai-limits.ts, so changing the default needs no migration.
ALTER TABLE users ADD COLUMN ai_limit_cents INTEGER;

-- What each user's agents cost per calendar month (UTC, 'YYYY-MM'). Kept apart from
-- agent_model_calls because those rows lose their owner when an agent is deleted, which must not
-- reset the user's spending.
CREATE TABLE IF NOT EXISTS user_ai_spend (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  -- USD, summed from what OpenRouter reported.
  cost REAL NOT NULL DEFAULT 0,
  -- When the "limit reached" email was claimed; NULL when it has not been sent.
  limit_email_at TEXT,
  PRIMARY KEY (user_id, month),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

INSERT INTO user_ai_spend (user_id, month, cost)
SELECT owner_id, substr(created_at, 1, 7), SUM(cost)
  FROM agent_model_calls
 WHERE cost > 0 AND owner_id IN (SELECT id FROM users)
 GROUP BY owner_id, substr(created_at, 1, 7);
