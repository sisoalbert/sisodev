import { type PushEnv, type PushMessage, type PushResult, sendPush } from "./push.ts";

export const NOTIFICATION_TYPES = ["chat", "reminder", "system"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATIONS_PAGE_SIZE = 30;
export const MAX_NOTIFICATIONS_PAGE_SIZE = 100;
/** Notifications older than this are pruned by the hourly scheduled run. */
export const NOTIFICATION_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** A user keeps at most this many push devices; registering another drops the oldest. */
export const MAX_PUSH_DEVICES_PER_USER = 20;
const MAX_TITLE_LENGTH = 120;
const MAX_BODY_LENGTH = 240;

export type NotificationRow = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  url: string | null;
  count: number;
  created_at: string;
  read_at: string | null;
};

export const NOTIFICATION_COLUMNS = "id, type, title, body, url, count, created_at, read_at";

export function toNotification(row: NotificationRow) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    url: row.url,
    count: row.count,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

export type NotificationInput = {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  /** In-app path opened on tap, e.g. `/chat/<id>`. */
  url?: string | null;
  /**
   * Collapses repeats into one row (and one notification on the device): later notifications
   * with the same key replace the earlier one, counting how many arrived while it was unread.
   * Omit for one-off notifications.
   */
  groupKey?: string;
  /** `false` only adds it to the list, e.g. when an alarm is already ringing. Default `true`. */
  push?: boolean;
};

function clip(value: string, max: number): string {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

/**
 * Stores each notification in the user's list, then pushes it to every device the user has
 * registered (unless `push` is false). Push problems are logged, never thrown: the list entry is what matters.
 */
export async function notifyUsers(
  env: PushEnv,
  inputs: NotificationInput[],
  now = new Date()
): Promise<{ notifications: ReturnType<typeof toNotification>[]; push: PushResult }> {
  if (inputs.length === 0) {
    return { notifications: [], push: { expo: 0, web: 0, removed: 0 } };
  }
  const nowIso = now.toISOString();

  const upserts = inputs.map((input) => {
    const id = crypto.randomUUID();
    return env.DB.prepare(
      `INSERT INTO notifications (id, user_id, type, group_key, title, body, url, count, created_at, read_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, NULL)
       ON CONFLICT (user_id, group_key) DO UPDATE SET
         type = excluded.type,
         title = excluded.title,
         body = excluded.body,
         url = excluded.url,
         count = CASE WHEN notifications.read_at IS NULL THEN notifications.count + 1 ELSE 1 END,
         created_at = excluded.created_at,
         read_at = NULL
       RETURNING ${NOTIFICATION_COLUMNS}`
    ).bind(
      id,
      input.userId,
      input.type,
      input.groupKey ?? id,
      clip(input.title, MAX_TITLE_LENGTH),
      clip(input.body, MAX_BODY_LENGTH),
      input.url ?? null,
      nowIso
    );
  });
  const results = await env.DB.batch<NotificationRow>(upserts);
  const rows = results.map((result) => result.results[0]);

  const userIds = [...new Set(inputs.map((input) => input.userId))];
  const { results: unread } = await env.DB.prepare(
    `SELECT user_id, COUNT(*) AS count FROM notifications
      WHERE user_id IN (SELECT value FROM json_each(?1)) AND read_at IS NULL
      GROUP BY user_id`
  )
    .bind(JSON.stringify(userIds))
    .all<{ user_id: string; count: number }>();
  const unreadByUser = new Map(unread.map((row) => [row.user_id, row.count]));

  const messages = inputs.flatMap((input, index): PushMessage[] => {
    if (input.push === false) {
      return [];
    }
    const row = rows[index];
    return [{
      userId: input.userId,
      notificationId: row.id,
      title: row.title,
      body: row.body,
      url: row.url,
      tag: input.groupKey ?? row.id,
      badge: unreadByUser.get(input.userId) ?? 0,
      channelId: input.type === "chat" ? "chat" : "default",
    }];
  });

  let push: PushResult = { expo: 0, web: 0, removed: 0 };
  try {
    push = await sendPush(env, messages, now);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "push_send_failed",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }

  return { notifications: rows.map(toNotification), push };
}

export async function notifyUser(env: PushEnv, input: NotificationInput, now = new Date()) {
  const { notifications, push } = await notifyUsers(env, [input], now);
  return { notification: notifications[0], push };
}

export async function unreadNotificationCount(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?1 AND read_at IS NULL")
    .bind(userId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/** Marks a collapsed group read, e.g. a chat's notification once the user has read the chat. */
export async function markNotificationGroupRead(
  db: D1Database,
  userId: string,
  groupKey: string,
  now = new Date()
): Promise<void> {
  await db
    .prepare(
      "UPDATE notifications SET read_at = ?3 WHERE user_id = ?1 AND group_key = ?2 AND read_at IS NULL"
    )
    .bind(userId, groupKey, now.toISOString())
    .run();
}

/**
 * Takes a deleted chat message out of the notifications list. Only acts while the entry still
 * shows that message: it then shows `replacement` (the newest message still unread), or is removed
 * when there is none. A push already delivered to a device cannot be recalled.
 */
export async function retractNotification(
  db: D1Database,
  input: {
    userId: string;
    groupKey: string;
    body: string;
    replacement: { body: string; count: number } | null;
  }
): Promise<void> {
  const body = clip(input.body, MAX_BODY_LENGTH);
  const statement = input.replacement
    ? db
        .prepare(
          `UPDATE notifications SET body = ?4, count = ?5
            WHERE user_id = ?1 AND group_key = ?2 AND body = ?3`
        )
        .bind(
          input.userId,
          input.groupKey,
          body,
          clip(input.replacement.body, MAX_BODY_LENGTH),
          input.replacement.count
        )
    : db
        .prepare("DELETE FROM notifications WHERE user_id = ?1 AND group_key = ?2 AND body = ?3")
        .bind(input.userId, input.groupKey, body);
  await statement.run();
}

export function chatNotificationGroup(conversationId: string): string {
  return `chat:${conversationId}`;
}

export async function pruneNotifications(db: D1Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - NOTIFICATION_RETENTION_MS).toISOString();
  const result = await db.prepare("DELETE FROM notifications WHERE created_at < ?1").bind(cutoff).run();
  return result.meta.changes;
}

// ---------------------------------------------------------------------------
// Device registration
// ---------------------------------------------------------------------------

const EXPO_TOKEN_PATTERN = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * Web Push endpoints must belong to a browser push service. The server POSTs to whatever endpoint
 * is registered, so an open list would let anyone point it at arbitrary URLs.
 */
const WEB_PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com", // Chrome, Edge (Chromium), Opera, Samsung Internet
  "push.services.mozilla.com", // Firefox
  "push.apple.com", // Safari (macOS 13+, iOS 16.4+ Home Screen apps)
  "notify.windows.com", // legacy Edge
];

export function isAllowedWebPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return false;
  }
  const host = url.hostname.toLowerCase();
  return WEB_PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export type PushDeviceInput =
  | { kind: "expo"; token: string; platform: "ios" | "android" }
  | { kind: "web"; token: string; p256dh: string; auth: string; platform: "web" };

export type PushDeviceInputResult = ({ ok: true } & { device: PushDeviceInput }) | { ok: false; error: string };

/**
 * Body: `{ kind: "expo", token, platform: "ios" | "android" }` or
 * `{ kind: "web", subscription: { endpoint, keys: { p256dh, auth } } }` (PushSubscription#toJSON).
 */
export function validatePushDeviceInput(body: unknown): PushDeviceInputResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  if (record.kind === "expo") {
    if (typeof record.token !== "string" || !EXPO_TOKEN_PATTERN.test(record.token)) {
      return { ok: false, error: "token must be an Expo push token" };
    }
    if (record.platform !== "ios" && record.platform !== "android") {
      return { ok: false, error: "platform must be ios or android" };
    }
    return { ok: true, device: { kind: "expo", token: record.token, platform: record.platform } };
  }

  if (record.kind === "web") {
    const subscription = record.subscription as
      | { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
      | undefined;
    const endpoint = subscription?.endpoint;
    const p256dh = subscription?.keys?.p256dh;
    const auth = subscription?.keys?.auth;
    if (typeof endpoint !== "string" || endpoint.length > 1024 || !isAllowedWebPushEndpoint(endpoint)) {
      return { ok: false, error: "subscription.endpoint must be a browser push service URL" };
    }
    if (typeof p256dh !== "string" || p256dh.length > 200 || !BASE64URL_PATTERN.test(p256dh)) {
      return { ok: false, error: "subscription.keys.p256dh is invalid" };
    }
    if (typeof auth !== "string" || auth.length > 100 || !BASE64URL_PATTERN.test(auth)) {
      return { ok: false, error: "subscription.keys.auth is invalid" };
    }
    return { ok: true, device: { kind: "web", token: endpoint, p256dh, auth, platform: "web" } };
  }

  return { ok: false, error: "kind must be expo or web" };
}
