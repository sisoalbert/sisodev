-- The phone or tablet model a session was started on (e.g. "iPhone 15 Pro"), shown on
-- Profile → Connections. Sent by the native apps in X-Device-Name; NULL for browsers (named from
-- their User-Agent) and for sessions whose app has not been opened since this was added.
ALTER TABLE sessions ADD COLUMN device_name TEXT;
