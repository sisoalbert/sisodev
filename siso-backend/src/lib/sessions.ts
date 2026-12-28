import { avatarUrl } from "./avatars.ts";
import { generateSessionToken, hasPasswordHash, sha256Hex } from "./crypto.ts";

export const SESSION_COOKIE_NAME = "siso_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const SESSION_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000; // 15 days
const SESSION_TOUCH_THROTTLE_MS = 60 * 60 * 1000; // 1 hour

export type AuthUser = {
  id: string;
  email: string;
  username: string | null;
  /** Public URL of the profile photo on the assets domain, or null. */
  avatarUrl: string | null;
  emailVerified: boolean;
  /** False for passwordless OAuth-only accounts (e.g. Google sign-up without a password). */
  hasPassword: boolean;
  createdAt: string;
};

export type ActiveSession = {
  id: string;
  userId: string;
  expiresAt: string;
};

export type CreatedSession = {
  id: string;
  token: string;
  expiresAt: string;
};

export type SessionMeta = {
  ipAddress: string | null;
  userAgent: string | null;
  /** Phone model from the native apps (lib/connections.ts), or null. */
  deviceName: string | null;
};

export async function createSession(
  db: D1Database,
  userId: string,
  meta: SessionMeta
): Promise<CreatedSession> {
  const id = crypto.randomUUID();
  const token = generateSessionToken();
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at, ip_address, user_agent, device_name)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
    )
    .bind(
      id,
      userId,
      tokenHash,
      expiresAt,
      nowIso,
      nowIso,
      meta.ipAddress,
      meta.userAgent,
      meta.deviceName
    )
    .run();

  return { id, token, expiresAt };
}

type SessionWithUserRow = {
  session_id: string;
  session_user_id: string;
  session_expires_at: string;
  session_last_seen_at: string;
  user_id: string;
  user_email: string;
  user_password_hash: string;
  user_username: string | null;
  user_avatar_key: string | null;
  user_email_verified: number;
  user_created_at: string;
};

export async function validateSession(
  db: D1Database,
  rawToken: string,
  assetsBaseUrl: string
): Promise<{ session: ActiveSession; user: AuthUser } | null> {
  if (!rawToken) {
    return null;
  }

  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.user_id AS session_user_id,
         s.expires_at AS session_expires_at,
         s.last_seen_at AS session_last_seen_at,
         u.id AS user_id,
         u.email AS user_email,
         u.password_hash AS user_password_hash,
         u.username AS user_username,
         u.avatar_key AS user_avatar_key,
         u.email_verified AS user_email_verified,
         u.created_at AS user_created_at
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?1`
    )
    .bind(tokenHash)
    .first<SessionWithUserRow>();

  if (!row) {
    return null;
  }

  const nowMs = Date.now();
  const expiresMs = Date.parse(row.session_expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    await db.prepare("DELETE FROM sessions WHERE id = ?1").bind(row.session_id).run();
    return null;
  }

  let effectiveExpiresAt = row.session_expires_at;
  const lastSeenMs = Date.parse(row.session_last_seen_at);
  const needsSlidingRenewal = expiresMs - nowMs < SESSION_RENEW_THRESHOLD_MS;
  const shouldTouch = !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > SESSION_TOUCH_THROTTLE_MS;

  // Throttle D1 session writes to preserve the Free-plan 100k row-writes/day allowance.
  if (needsSlidingRenewal || shouldTouch) {
    const nowIso = new Date(nowMs).toISOString();
    if (needsSlidingRenewal) {
      effectiveExpiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();
    }
    await db
      .prepare("UPDATE sessions SET last_seen_at = ?1, expires_at = ?2 WHERE id = ?3")
      .bind(nowIso, effectiveExpiresAt, row.session_id)
      .run();
  }

  return {
    session: {
      id: row.session_id,
      userId: row.session_user_id,
      expiresAt: effectiveExpiresAt,
    },
    user: {
      id: row.user_id,
      email: row.user_email,
      username: row.user_username,
      avatarUrl: avatarUrl(assetsBaseUrl, row.user_avatar_key),
      emailVerified: row.user_email_verified === 1,
      hasPassword: hasPasswordHash(row.user_password_hash),
      createdAt: row.user_created_at,
    },
  };
}

export async function revokeSessionById(db: D1Database, sessionId: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE id = ?1").bind(sessionId).run();
}

export async function revokeAllUserSessions(db: D1Database, userId: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId).run();
}

export function buildSessionCookie(token: string, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}
