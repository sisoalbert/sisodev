-- Notifications: the in-app list (Profile → Notifications) and the devices that receive them as
-- push notifications. Written by lib/notifications.ts; see docs/notifications.md.

-- One row per notification shown in the app. `group_key` collapses repeats into one row: every
-- chat message from a conversation updates the row `chat:<conversationId>` (bumping `count` while
-- it is unread) instead of adding a row per message, which keeps the list and the D1 write
-- budget small. One-off notifications use their own id as the key.
-- Rows older than 90 days are pruned by the hourly run of the scheduled handler.
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('chat', 'reminder', 'system')),
  group_key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  -- In-app path opened when the notification is tapped (e.g. /chat/<id>), or NULL.
  url TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  read_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_group ON notifications(user_id, group_key);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);

-- Devices that receive push notifications: an Expo push token (iOS/Android) or a browser Web Push
-- subscription (endpoint + keys). Each belongs to the session that registered it, so signing out,
-- signing out everywhere, a password reset and account deletion all remove it with the session.
CREATE TABLE IF NOT EXISTS push_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expo', 'web')),
  -- Expo push token, or the Web Push endpoint URL.
  token TEXT NOT NULL UNIQUE,
  -- Web Push subscription keys (base64url); NULL for Expo.
  p256dh TEXT,
  auth TEXT,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_push_devices_session ON push_devices(session_id);

-- Expo push tickets waiting for their receipt. Every 15 minutes the scheduled handler asks Expo for
-- the receipts and removes devices that report DeviceNotRegistered (the app was uninstalled).
CREATE TABLE IF NOT EXISTS push_tickets (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (device_id) REFERENCES push_devices(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_tickets_created ON push_tickets(created_at);
