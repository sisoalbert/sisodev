import { Hono } from "hono";
import {
  MAX_NOTIFICATIONS_PAGE_SIZE,
  MAX_PUSH_DEVICES_PER_USER,
  NOTIFICATION_COLUMNS,
  NOTIFICATIONS_PAGE_SIZE,
  type NotificationRow,
  notifyUser,
  toNotification,
  unreadNotificationCount,
  validatePushDeviceInput,
} from "../lib/notifications.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import { readBoundedJson } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

/** The signed-in user's notification list and push device registration (docs/notifications.md). */
export const notificationsRoutes = new Hono<AppEnv>();

notificationsRoutes.use("*", noStoreMiddleware);
notificationsRoutes.use("*", requireAuth);

/**
 * Newest first. Paging: pass the previous page's `nextCursor` as `cursor`.
 * The cursor is `<createdAt>|<id>` so rows with the same timestamp are never skipped.
 */
notificationsRoutes.get("/", async (c) => {
  const user = c.get("user");
  const limitParam = Number(c.req.query("limit") ?? NOTIFICATIONS_PAGE_SIZE);
  const limit = Number.isInteger(limitParam)
    ? Math.min(Math.max(limitParam, 1), MAX_NOTIFICATIONS_PAGE_SIZE)
    : NOTIFICATIONS_PAGE_SIZE;

  const cursor = c.req.query("cursor");
  let cursorCreatedAt: string | null = null;
  let cursorId: string | null = null;
  if (cursor) {
    const [createdAt, id] = cursor.split("|");
    if (!createdAt || !id || Number.isNaN(Date.parse(createdAt))) {
      return c.json({ error: "Invalid cursor" }, 400);
    }
    cursorCreatedAt = createdAt;
    cursorId = id;
  }

  const [{ results }, unreadCount] = await Promise.all([
    c.env.DB.prepare(
      `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
        WHERE user_id = ?1
          AND (?2 IS NULL OR created_at < ?2 OR (created_at = ?2 AND id < ?3))
        ORDER BY created_at DESC, id DESC
        LIMIT ?4`
    )
      .bind(user.id, cursorCreatedAt, cursorId, limit + 1)
      .all<NotificationRow>(),
    unreadNotificationCount(c.env.DB, user.id),
  ]);

  const page = results.slice(0, limit);
  const last = page.at(-1);
  return c.json(
    {
      notifications: page.map(toNotification),
      unreadCount,
      nextCursor: results.length > limit && last ? `${last.created_at}|${last.id}` : null,
    },
    200
  );
});

notificationsRoutes.get("/unread-count", async (c) => {
  const user = c.get("user");
  return c.json({ unreadCount: await unreadNotificationCount(c.env.DB, user.id) }, 200);
});

/** The VAPID public key browsers subscribe with; null when web push is not configured. */
notificationsRoutes.get("/web-push-key", (c) => {
  const configured = Boolean(c.env.VAPID_PUBLIC_KEY && c.env.VAPID_PRIVATE_KEY);
  return c.json({ publicKey: configured ? c.env.VAPID_PUBLIC_KEY : null }, 200);
});

notificationsRoutes.post("/read-all", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  await c.env.DB.prepare(
    "UPDATE notifications SET read_at = ?2 WHERE user_id = ?1 AND read_at IS NULL"
  )
    .bind(user.id, new Date().toISOString())
    .run();
  return c.json({ unreadCount: 0 }, 200);
});

/** Sends a test notification to all of the user's devices (and adds it to the list). */
notificationsRoutes.post("/test", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const limit = await new D1RateLimiter(c.env.DB).consume(
    `notification-test:user:${user.id}`,
    RATE_LIMITS.testNotificationUser.limit,
    RATE_LIMITS.testNotificationUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many test notifications. Please wait a moment." }, 429);
  }

  const { notification, push } = await notifyUser(c.env, {
    userId: user.id,
    type: "system",
    title: "Test notification",
    body: "Notifications are working on this account.",
    url: "/profile/notifications",
  });
  return c.json({ notification, delivered: push.expo + push.web }, 201);
});

notificationsRoutes.post("/devices", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const session = c.get("session");

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const validated = validatePushDeviceInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const limit = await new D1RateLimiter(c.env.DB).consume(
    `push-device:user:${user.id}`,
    RATE_LIMITS.registerPushDeviceUser.limit,
    RATE_LIMITS.registerPushDeviceUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please wait a moment." }, 429);
  }

  const { device } = validated;
  const nowIso = new Date().toISOString();
  // A token is one device: registering it again (another account signed in on the same phone or
  // browser, or a new session) moves it to this user and session.
  const [upserted] = await c.env.DB.batch<{ id: string }>([
    c.env.DB.prepare(
      `INSERT INTO push_devices (id, user_id, session_id, kind, token, p256dh, auth, platform, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
       ON CONFLICT (token) DO UPDATE SET
         user_id = excluded.user_id,
         session_id = excluded.session_id,
         kind = excluded.kind,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         platform = excluded.platform,
         updated_at = excluded.updated_at
       RETURNING id`
    ).bind(
      crypto.randomUUID(),
      user.id,
      session.id,
      device.kind,
      device.token,
      device.kind === "web" ? device.p256dh : null,
      device.kind === "web" ? device.auth : null,
      device.platform,
      nowIso
    ),
    c.env.DB.prepare(
      `DELETE FROM push_devices WHERE user_id = ?1 AND id NOT IN (
         SELECT id FROM push_devices WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT ?2)`
    ).bind(user.id, MAX_PUSH_DEVICES_PER_USER),
  ]);

  return c.json({ device: { id: upserted.results[0].id, kind: device.kind } }, 201);
});

/** Stops push to one device of this user. Body: `{ token }` (Expo token or web endpoint). */
notificationsRoutes.delete("/devices", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const token = (parsed.data as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || token.length === 0 || token.length > 1024) {
    return c.json({ error: "token is required" }, 400);
  }
  await c.env.DB.prepare("DELETE FROM push_devices WHERE user_id = ?1 AND token = ?2")
    .bind(user.id, token)
    .run();
  return c.body(null, 204);
});

notificationsRoutes.post("/:id/read", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    `UPDATE notifications SET read_at = COALESCE(read_at, ?3)
      WHERE id = ?1 AND user_id = ?2
      RETURNING ${NOTIFICATION_COLUMNS}`
  )
    .bind(c.req.param("id"), user.id, new Date().toISOString())
    .first<NotificationRow>();
  if (!row) {
    return c.json({ error: "Notification not found" }, 404);
  }
  return c.json(
    {
      notification: toNotification(row),
      unreadCount: await unreadNotificationCount(c.env.DB, user.id),
    },
    200
  );
});

notificationsRoutes.delete("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const result = await c.env.DB.prepare("DELETE FROM notifications WHERE id = ?1 AND user_id = ?2")
    .bind(c.req.param("id"), user.id)
    .run();
  if (result.meta.changes === 0) {
    return c.json({ error: "Notification not found" }, 404);
  }
  return c.body(null, 204);
});

/** Clears the whole list. */
notificationsRoutes.delete("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  await c.env.DB.prepare("DELETE FROM notifications WHERE user_id = ?1").bind(user.id).run();
  return c.body(null, 204);
});
