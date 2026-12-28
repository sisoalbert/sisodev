-- The Accounting tab of the admin dashboard (docs/admin.md): money an admin adds by hand, less what
-- the recorded model calls cost (agent_model_calls, 0019).

-- Append-only: a mistake is corrected with a negative entry, so the history always explains the
-- balance.
CREATE TABLE IF NOT EXISTS accounting_entries (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  -- US cents, so sums are exact. Negative for a correction.
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  note TEXT NOT NULL DEFAULT '',
  -- The admin who added it; the entry stays when that account is deleted.
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_accounting_entries_created ON accounting_entries(created_at, id);

-- What model calls cost that have since been pruned (365 days). Without it, pruning a call would
-- give its cost back to the balance. Always exactly one row.
CREATE TABLE IF NOT EXISTS accounting_pruned_costs (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cost REAL NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO accounting_pruned_costs (id, cost) VALUES (1, 0);
