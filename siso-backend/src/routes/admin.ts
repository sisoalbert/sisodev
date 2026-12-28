import { Hono } from "hono";
import {
  DEFAULT_AI_LIMIT_CENTS,
  MAX_AI_LIMIT_CENTS,
  setAiLimit,
  toAiUsage,
} from "../lib/ai-limits.ts";
import { detectPlatform, recordAuditEvent, requestOrigin } from "../lib/audit.ts";
import { avatarUrl } from "../lib/avatars.ts";
import { hasPasswordHash } from "../lib/crypto.ts";
import { revokeAllUserSessions } from "../lib/sessions.ts";
import { readBoundedJson } from "../lib/validation.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";
import { adminAccountingRoutes } from "./admin-accounting.ts";
import { adminAgentsRoutes } from "./admin-agents.ts";
import { adminCostsRoutes } from "./admin-costs.ts";

/**
 * Admin API for the siso-admin dashboard (docs/admin.md). Every route needs a signed-in account
 * whose `users.role` is 'admin'.
 *
 * Privacy: admins see account metadata (email, username, sign-up origin, sessions, counts) but
 * never user content: no note titles or bodies, chats between people, raw IP addresses or
 * password hashes. The one exception is AI agents (routes/admin-agents.ts, `/agents`): an
 * agent's persona, memory, reminders and its chat with its owner, with every view audited.
 */

export type Role = "user" | "admin";
const ROLES: readonly Role[] = ["user", "admin"];

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_QUERY_LENGTH = 100;
const SIGNUP_CHART_DAYS = 30;
const MAX_USER_AGENT_LENGTH = 160;

const USER_SORTS = {
  newest: "u.created_at DESC",
  oldest: "u.created_at ASC",
  email: "u.email ASC",
  last_seen: "last_seen_at IS NULL, last_seen_at DESC",
} as const;
type UserSort = keyof typeof USER_SORTS;

type AdminUserRow = {
  id: string;
  email: string;
  username: string | null;
  role: Role;
  password_hash: string;
  avatar_key: string | null;
  email_verified: number;
  created_at: string;
  signup_country: string | null;
  signup_city: string | null;
  signup_platform: string | null;
  signup_network: string | null;
  last_seen_at: string | null;
  google_linked: number;
  note_count: number;
  is_agent: number;
  ai_limit_cents: number | null;
  ai_spent: number;
};

const ADMIN_USER_COLUMNS = `
  u.id, u.email, u.username, u.role, u.password_hash, u.avatar_key, u.email_verified,
  u.created_at, u.signup_country, u.signup_city, u.signup_platform, u.signup_network, u.is_agent, u.ai_limit_cents,
  COALESCE((SELECT m.cost FROM user_ai_spend m
             WHERE m.user_id = u.id AND m.month = strftime('%Y-%m', 'now')), 0) AS ai_spent,
  (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at,
  EXISTS (SELECT 1 FROM oauth_identities o WHERE o.user_id = u.id) AS google_linked,
  (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id) AS note_count`;

function toAdminUser(row: AdminUserRow, assetsBaseUrl: string) {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    role: row.role,
    avatarUrl: avatarUrl(assetsBaseUrl, row.avatar_key),
    emailVerified: row.email_verified === 1,
    hasPassword: hasPasswordHash(row.password_hash),
    googleLinked: row.google_linked === 1,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    noteCount: row.note_count,
    /** AI agent spending this month (UTC) and the limit on it; null for an agent's own account. */
    ai: row.is_agent === 1 ? null : { ...toAiUsage(row), defaultLimitCents: DEFAULT_AI_LIMIT_CENTS },
    signup: {
      country: row.signup_country,
      city: row.signup_city,
      platform: row.signup_platform,
      network: row.signup_network,
    },
  };
}

function parseIntParam(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw === undefined ? NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(Math.max(value, min), max);
}

/** Escapes LIKE wildcards so a search for `a_b` matches the literal text. */
function likeContains(query: string): string {
  return `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function isoDaysAgo(now: number, days: number): string {
  return new Date(now - days * DAY_MS).toISOString();
}

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", noStoreMiddleware);
adminRoutes.use("*", requireAuth);
adminRoutes.use("*", requireAdmin);

// AI agents: their chats and run traces. Mounted after the middlewares above, so admin-only.
adminRoutes.route("/agents", adminAgentsRoutes);
// What the agents' model calls cost: numbers and IDs only.
adminRoutes.route("/costs", adminCostsRoutes);
// The balance: money added by hand, less those costs.
adminRoutes.route("/accounting", adminAccountingRoutes);

/** The signed-in admin; the dashboard calls it after sign-in to check access. */
adminRoutes.get("/me", (c) => {
  return c.json({ user: { ...c.get("user"), role: "admin" as Role } }, 200);
});

/** Everything the Overview tab shows, in one D1 batch. */
adminRoutes.get("/stats", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const day = isoDaysAgo(now, 1);
  const week = isoDaysAgo(now, 7);
  const month = isoDaysAgo(now, 30);
  const chartStart = new Date(now - (SIGNUP_CHART_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);

  const [
    users,
    active,
    sessions,
    content,
    reminders,
    notifications,
    devices,
    signupsByDay,
    signupsByPlatform,
    signupsByCountry,
    auditByEvent,
  ] = await db.batch([
    db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(role = 'admin') AS admins,
           SUM(email_verified = 1) AS verified,
           SUM(created_at >= ?1) AS new_24h,
           SUM(created_at >= ?2) AS new_7d,
           SUM(created_at >= ?3) AS new_30d
         FROM users`
      )
      .bind(day, week, month),
    // last_seen_at is touched at most hourly (lib/sessions.ts), so these are approximate.
    db
      .prepare(
        `SELECT
           COUNT(DISTINCT CASE WHEN last_seen_at >= ?1 THEN user_id END) AS dau,
           COUNT(DISTINCT CASE WHEN last_seen_at >= ?2 THEN user_id END) AS wau,
           COUNT(DISTINCT CASE WHEN last_seen_at >= ?3 THEN user_id END) AS mau
         FROM sessions`
      )
      .bind(day, week, month),
    db.prepare("SELECT COUNT(*) AS active FROM sessions WHERE expires_at > ?1").bind(nowIso),
    db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM notes) AS notes,
         (SELECT COUNT(*) FROM note_assets) AS photos,
         (SELECT COALESCE(SUM(bytes), 0) FROM note_assets) AS photo_bytes,
         (SELECT COUNT(*) FROM conversations) AS conversations,
         (SELECT COUNT(*) FROM conversations WHERE last_message_at IS NOT NULL) AS active_conversations,
         (SELECT COALESCE(SUM(last_message_seq), 0) FROM conversations) AS messages,
         (SELECT COUNT(*) FROM users WHERE avatar_key IS NOT NULL) AS avatars`
    ),
    db.prepare("SELECT status, COUNT(*) AS count FROM reminders GROUP BY status"),
    db.prepare(
      `SELECT type, COUNT(*) AS count, SUM(read_at IS NULL) AS unread
       FROM notifications GROUP BY type`
    ),
    db.prepare("SELECT platform, COUNT(*) AS count FROM push_devices GROUP BY platform"),
    db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count
         FROM users WHERE created_at >= ?1 GROUP BY day ORDER BY day`
      )
      .bind(chartStart),
    db.prepare(
      `SELECT COALESCE(signup_platform, 'unknown') AS platform, COUNT(*) AS count
       FROM users GROUP BY 1 ORDER BY count DESC`
    ),
    db.prepare(
      `SELECT COALESCE(signup_country, '??') AS country, COUNT(*) AS count
       FROM users GROUP BY 1 ORDER BY count DESC LIMIT 8`
    ),
    db
      .prepare(
        `SELECT event, COUNT(*) AS count FROM audit_events
         WHERE created_at >= ?1 GROUP BY event ORDER BY count DESC`
      )
      .bind(week),
  ]);

  type Counts = Record<string, number | null>;
  const first = (result: D1Result) => (result.results[0] ?? {}) as Counts;
  const n = (value: number | null | undefined) => value ?? 0;
  const u = first(users);
  const a = first(active);
  const cnt = first(content);

  // Fill missing days with zero so the chart has one bar per day.
  const byDay = new Map(
    (signupsByDay.results as { day: string; count: number }[]).map((r) => [r.day, r.count])
  );
  const signupSeries = Array.from({ length: SIGNUP_CHART_DAYS }, (_, i) => {
    const dayKey = new Date(now - (SIGNUP_CHART_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    return { day: dayKey, count: byDay.get(dayKey) ?? 0 };
  });

  return c.json(
    {
      generatedAt: nowIso,
      users: {
        total: n(u.total),
        admins: n(u.admins),
        verified: n(u.verified),
        new24h: n(u.new_24h),
        new7d: n(u.new_7d),
        new30d: n(u.new_30d),
      },
      activeUsers: { day: n(a.dau), week: n(a.wau), month: n(a.mau) },
      activeSessions: n(first(sessions).active),
      content: {
        notes: n(cnt.notes),
        photos: n(cnt.photos),
        photoBytes: n(cnt.photo_bytes),
        conversations: n(cnt.conversations),
        activeConversations: n(cnt.active_conversations),
        messages: n(cnt.messages),
        avatars: n(cnt.avatars),
      },
      reminders: reminders.results as { status: string; count: number }[],
      notifications: notifications.results as { type: string; count: number; unread: number }[],
      pushDevices: devices.results as { platform: string; count: number }[],
      signupsByDay: signupSeries,
      signupsByPlatform: signupsByPlatform.results as { platform: string; count: number }[],
      signupsByCountry: signupsByCountry.results as { country: string; count: number }[],
      auditLast7d: auditByEvent.results as { event: string; count: number }[],
    },
    200
  );
});

/** Paged, searchable user list. `q` matches email or username; `role` filters. */
adminRoutes.get("/users", async (c) => {
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, MAX_QUERY_LENGTH);
  const roleParam = c.req.query("role");
  const role = ROLES.includes(roleParam as Role) ? (roleParam as Role) : null;
  const sortParam = c.req.query("sort") ?? "newest";
  const sort: UserSort = sortParam in USER_SORTS ? (sortParam as UserSort) : "newest";
  const limit = parseIntParam(c.req.query("limit"), DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const offset = parseIntParam(c.req.query("offset"), 0, 0, 1_000_000);

  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    params.push(likeContains(q));
    const p = `?${params.length}`;
    where.push(`(u.email LIKE ${p} ESCAPE '\\' OR u.username LIKE ${p} ESCAPE '\\')`);
  }
  if (role) {
    params.push(role);
    where.push(`u.role = ?${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [list, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT ${ADMIN_USER_COLUMNS} FROM users u ${whereSql}
       ORDER BY ${USER_SORTS[sort]} LIMIT ${limit} OFFSET ${offset}`
    ).bind(...params),
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM users u ${whereSql}`).bind(...params),
  ]);

  return c.json(
    {
      users: (list.results as AdminUserRow[]).map((row) => toAdminUser(row, c.env.ASSETS_BASE_URL)),
      total: (total.results[0] as { total: number }).total,
      limit,
      offset,
    },
    200
  );
});

adminRoutes.get("/users/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const nowIso = new Date().toISOString();

  const [userResult, counts, sessions, devices, events, agents] = await db.batch([
    db.prepare(`SELECT ${ADMIN_USER_COLUMNS} FROM users u WHERE u.id = ?1`).bind(id),
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM notes WHERE user_id = ?1) AS notes,
           (SELECT COUNT(*) FROM note_assets WHERE user_id = ?1) AS photos,
           (SELECT COALESCE(SUM(bytes), 0) FROM note_assets WHERE user_id = ?1) AS photo_bytes,
           (SELECT COUNT(*) FROM conversations WHERE user_a_id = ?1 OR user_b_id = ?1) AS conversations,
           (SELECT COUNT(*) FROM reminders WHERE user_id = ?1) AS reminders,
           (SELECT COUNT(*) FROM notifications WHERE user_id = ?1) AS notifications`
      )
      .bind(id),
    db
      .prepare(
        `SELECT id, created_at, last_seen_at, expires_at, user_agent FROM sessions
         WHERE user_id = ?1 AND expires_at > ?2 ORDER BY last_seen_at DESC`
      )
      .bind(id, nowIso),
    db
      .prepare(
        "SELECT id, kind, platform, created_at, updated_at FROM push_devices WHERE user_id = ?1 ORDER BY updated_at DESC"
      )
      .bind(id),
    db
      .prepare(
        `SELECT id, event, method, country, city, platform, network, created_at FROM audit_events
         WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 50`
      )
      .bind(id),
    // The user's AI agents (names and activity only; the agent page has the content).
    db
      .prepare(
        `SELECT a.user_id, a.name, u.username AS handle, a.color, a.created_at,
                (SELECT MAX(c.last_message_at) FROM conversations c
                  WHERE c.user_a_id = a.user_id OR c.user_b_id = a.user_id) AS last_message_at,
                (SELECT COALESCE(SUM(c.last_message_seq), 0) FROM conversations c
                  WHERE c.user_a_id = a.user_id OR c.user_b_id = a.user_id) AS messages,
                (SELECT COUNT(*) FROM reminders r
                  WHERE r.agent_user_id = a.user_id AND r.status = 'scheduled') AS scheduled_reminders
           FROM agents a JOIN users u ON u.id = a.user_id
          WHERE a.owner_id = ?1 ORDER BY a.created_at DESC`
      )
      .bind(id),
  ]);

  const row = userResult.results[0] as AdminUserRow | undefined;
  if (!row) {
    return c.json({ error: "User not found" }, 404);
  }
  const k = counts.results[0] as Record<string, number>;

  type SessionRow = {
    id: string;
    created_at: string;
    last_seen_at: string;
    expires_at: string;
    user_agent: string | null;
  };

  return c.json(
    {
      user: toAdminUser(row, c.env.ASSETS_BASE_URL),
      counts: {
        notes: k.notes,
        photos: k.photos,
        photoBytes: k.photo_bytes,
        conversations: k.conversations,
        reminders: k.reminders,
        notifications: k.notifications,
      },
      // Raw IP addresses are deliberately left out.
      sessions: (sessions.results as SessionRow[]).map((s) => ({
        id: s.id,
        createdAt: s.created_at,
        lastSeenAt: s.last_seen_at,
        expiresAt: s.expires_at,
        platform: detectPlatform(s.user_agent),
        userAgent: s.user_agent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
        current: s.id === c.get("session").id,
      })),
      pushDevices: (
        devices.results as {
          id: string;
          kind: string;
          platform: string;
          created_at: string;
          updated_at: string;
        }[]
      ).map((d) => ({
        id: d.id,
        kind: d.kind,
        platform: d.platform,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      })),
      events: (events.results as AuditRow[]).map(toAuditEvent),
      agents: (
        agents.results as {
          user_id: string;
          name: string;
          handle: string | null;
          color: string;
          created_at: string;
          last_message_at: string | null;
          messages: number;
          scheduled_reminders: number;
        }[]
      ).map((a) => ({
        userId: a.user_id,
        name: a.name,
        handle: a.handle,
        color: a.color,
        createdAt: a.created_at,
        lastMessageAt: a.last_message_at,
        messages: a.messages,
        scheduledReminders: a.scheduled_reminders,
      })),
    },
    200
  );
});

/** Changes a user's role. Admins cannot change their own role, so one admin always remains. */
adminRoutes.patch("/users/:id", requireCsrfForCookieAuth, async (c) => {
  const id = c.req.param("id");
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const body = parsed.data as { role?: unknown } | null;
  const role = body?.role;
  if (typeof role !== "string" || !ROLES.includes(role as Role)) {
    return c.json({ error: "role must be 'user' or 'admin'" }, 400);
  }
  if (id === c.get("user").id) {
    return c.json({ error: "You cannot change your own role" }, 400);
  }

  const result = await c.env.DB.prepare(
    "UPDATE users SET role = ?1, updated_at = ?2 WHERE id = ?3 AND role <> ?1"
  )
    .bind(role, new Date().toISOString(), id)
    .run();

  if ((result.meta.changes ?? 0) === 0) {
    const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?1").bind(id).first();
    if (!exists) {
      return c.json({ error: "User not found" }, 404);
    }
  } else {
    await recordAuditEvent(c.env.DB, {
      event: "admin_role_changed",
      userId: id,
      origin: requestOrigin(c.req.raw),
    });
  }

  return c.json({ id, role }, 200);
});

/**
 * Sets how much a user's AI agents may cost per month, in whole US cents; null goes back to the
 * default. Admins can change their own.
 */
adminRoutes.put("/users/:id/ai-limit", requireCsrfForCookieAuth, async (c) => {
  const id = c.req.param("id");
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const limitCents = (parsed.data as { limitCents?: unknown } | null)?.limitCents;
  if (
    limitCents !== null &&
    (typeof limitCents !== "number" ||
      !Number.isSafeInteger(limitCents) ||
      limitCents < 0 ||
      limitCents > MAX_AI_LIMIT_CENTS)
  ) {
    return c.json({ error: `The limit must be from $0 to $${MAX_AI_LIMIT_CENTS / 100}` }, 400);
  }
  const usage = await setAiLimit(c.env.DB, id, limitCents, new Date());
  if (!usage) {
    return c.json({ error: "User not found" }, 404);
  }
  await recordAuditEvent(c.env.DB, {
    event: "admin_ai_limit_changed",
    userId: id,
    origin: requestOrigin(c.req.raw),
  });
  return c.json({ ai: { ...usage, defaultLimitCents: DEFAULT_AI_LIMIT_CENTS } }, 200);
});

/** Signs a user out everywhere (their push devices go with their sessions). */
adminRoutes.post("/users/:id/revoke-sessions", requireCsrfForCookieAuth, async (c) => {
  const id = c.req.param("id");
  if (id === c.get("user").id) {
    return c.json({ error: "Use sign out everywhere for your own account" }, 400);
  }
  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?1").bind(id).first();
  if (!exists) {
    return c.json({ error: "User not found" }, 404);
  }
  await revokeAllUserSessions(c.env.DB, id);
  await recordAuditEvent(c.env.DB, {
    event: "admin_sessions_revoked",
    userId: id,
    origin: requestOrigin(c.req.raw),
  });
  return c.json({ ok: true }, 200);
});

type AuditRow = {
  id: string;
  user_id?: string | null;
  email?: string | null;
  event: string;
  method: string | null;
  country: string | null;
  city: string | null;
  platform: string | null;
  network: string | null;
  created_at: string;
};

function toAuditEvent(row: AuditRow) {
  return {
    id: row.id,
    userId: row.user_id ?? null,
    email: row.email ?? null,
    event: row.event,
    method: row.method,
    country: row.country,
    city: row.city,
    platform: row.platform,
    network: row.network,
    createdAt: row.created_at,
  };
}

/** Security activity log, newest first, paged by `before` (a created_at cursor). */
adminRoutes.get("/audit-events", async (c) => {
  const event = c.req.query("event");
  const before = c.req.query("before");
  const limit = parseIntParam(c.req.query("limit"), 50, 1, MAX_PAGE_SIZE);

  const where: string[] = [];
  const params: unknown[] = [];
  if (event && /^[a-z_]{1,40}$/.test(event)) {
    params.push(event);
    where.push(`a.event = ?${params.length}`);
  }
  if (before && !Number.isNaN(Date.parse(before))) {
    params.push(before);
    where.push(`a.created_at < ?${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.user_id, u.email, a.event, a.method, a.country, a.city, a.platform,
            a.network, a.created_at
     FROM audit_events a LEFT JOIN users u ON u.id = a.user_id
     ${whereSql} ORDER BY a.created_at DESC LIMIT ${limit + 1}`
  )
    .bind(...params)
    .all<AuditRow>();

  const page = results.slice(0, limit);
  return c.json(
    {
      events: page.map(toAuditEvent),
      nextBefore: results.length > limit ? page[page.length - 1].created_at : null,
    },
    200
  );
});
