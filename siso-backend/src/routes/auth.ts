import { Hono } from "hono";
import {
  dummyVerifyPassword,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../lib/crypto.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import {
  type AuthUser,
  buildClearSessionCookie,
  buildSessionCookie,
  createSession,
  revokeAllUserSessions,
  revokeSessionById,
} from "../lib/sessions.ts";
import {
  readBoundedJson,
  validateCredentials,
  validatePasswordConfirmation,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP")?.trim() || "unknown";
}

function isBearerMode(request: Request): boolean {
  return request.headers.get("X-Auth-Mode")?.trim().toLowerCase() === "bearer";
}

function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return message.includes("unique constraint") || message.includes("sqlite_constraint_unique");
}

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  email_verified: number;
  created_at: string;
};

export const authRoutes = new Hono<AppEnv>();

authRoutes.use("*", noStoreMiddleware);

authRoutes.post("/register", async (c) => {
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ip = getClientIp(c.req.raw);
  const ipKey = `register:ip:${await sha256Hex(ip)}`;

  const ipLimit = await rateLimiter.consume(
    ipKey,
    RATE_LIMITS.registerIp.limit,
    RATE_LIMITS.registerIp.windowSeconds
  );
  if (!ipLimit.allowed) {
    c.header("Retry-After", String(ipLimit.retryAfterSeconds));
    return c.json({ error: "Too many registration attempts. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateCredentials(parsed.data, "register");
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const passwordHash = await hashPassword(validated.password);
  const userId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  try {
    await c.env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, email_verified, created_at, updated_at)
       VALUES (?1, ?2, ?3, 0, ?4, ?5)`
    )
      .bind(userId, validated.email, passwordHash, nowIso, nowIso)
      .run();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json({ error: "An account with this email already exists" }, 409);
    }
    throw error;
  }

  const session = await createSession(c.env.DB, userId, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
  });

  const user: AuthUser = {
    id: userId,
    email: validated.email,
    emailVerified: false,
    createdAt: nowIso,
  };

  if (isBearerMode(c.req.raw)) {
    return c.json({ user, sessionToken: session.token, expiresAt: session.expiresAt }, 201);
  }

  c.header("Set-Cookie", buildSessionCookie(session.token, c.env.COOKIE_SECURE === "true"));
  return c.json({ user }, 201);
});

authRoutes.post("/login", async (c) => {
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ip = getClientIp(c.req.raw);
  const ipKey = `login:ip:${await sha256Hex(ip)}`;

  const ipLimit = await rateLimiter.consume(
    ipKey,
    RATE_LIMITS.loginIp.limit,
    RATE_LIMITS.loginIp.windowSeconds
  );
  if (!ipLimit.allowed) {
    c.header("Retry-After", String(ipLimit.retryAfterSeconds));
    return c.json({ error: "Too many login attempts. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateCredentials(parsed.data, "login");
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const emailKey = `login:email:${await sha256Hex(validated.email)}`;
  const emailLimit = await rateLimiter.check(emailKey, RATE_LIMITS.loginEmailFailures.limit);
  if (!emailLimit.allowed) {
    c.header("Retry-After", String(emailLimit.retryAfterSeconds));
    return c.json({ error: "Too many failed login attempts. Please try again later." }, 429);
  }

  const userRow = await c.env.DB.prepare(
    "SELECT id, email, password_hash, email_verified, created_at FROM users WHERE email = ?1"
  )
    .bind(validated.email)
    .first<UserRow>();

  if (!userRow) {
    await dummyVerifyPassword(validated.password);
    await rateLimiter.consume(
      emailKey,
      RATE_LIMITS.loginEmailFailures.limit,
      RATE_LIMITS.loginEmailFailures.windowSeconds
    );
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const isPasswordValid = await verifyPassword(validated.password, userRow.password_hash);
  if (!isPasswordValid) {
    await rateLimiter.consume(
      emailKey,
      RATE_LIMITS.loginEmailFailures.limit,
      RATE_LIMITS.loginEmailFailures.windowSeconds
    );
    return c.json({ error: "Invalid email or password" }, 401);
  }

  await rateLimiter.reset(emailKey);

  const session = await createSession(c.env.DB, userRow.id, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
  });

  const user: AuthUser = {
    id: userRow.id,
    email: userRow.email,
    emailVerified: userRow.email_verified === 1,
    createdAt: userRow.created_at,
  };

  if (isBearerMode(c.req.raw)) {
    return c.json({ user, sessionToken: session.token, expiresAt: session.expiresAt }, 200);
  }

  c.header("Set-Cookie", buildSessionCookie(session.token, c.env.COOKIE_SECURE === "true"));
  return c.json({ user }, 200);
});

authRoutes.post("/logout", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const session = c.get("session");
  await revokeSessionById(c.env.DB, session.id);

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});

authRoutes.post("/logout-all", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  await revokeAllUserSessions(c.env.DB, user.id);

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});

authRoutes.get("/me", requireAuth, (c) => {
  return c.json({ user: c.get("user") }, 200);
});

authRoutes.delete("/me", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const emailHash = await sha256Hex(user.email);
  const deleteLimitKey = `delete:email:${emailHash}`;
  const loginLimitKey = `login:email:${emailHash}`;

  const limitStatus = await rateLimiter.check(
    deleteLimitKey,
    RATE_LIMITS.deleteEmailFailures.limit
  );
  if (!limitStatus.allowed) {
    c.header("Retry-After", String(limitStatus.retryAfterSeconds));
    return c.json({ error: "Too many failed attempts. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validatePasswordConfirmation(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const userRow = await c.env.DB.prepare("SELECT password_hash FROM users WHERE id = ?1")
    .bind(user.id)
    .first<{ password_hash: string }>();

  if (!userRow) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const isPasswordValid = await verifyPassword(validated.password, userRow.password_hash);
  if (!isPasswordValid) {
    await rateLimiter.consume(
      deleteLimitKey,
      RATE_LIMITS.deleteEmailFailures.limit,
      RATE_LIMITS.deleteEmailFailures.windowSeconds
    );
    return c.json({ error: "Invalid password" }, 401);
  }

  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM rate_limits WHERE key IN (?1, ?2)").bind(
      deleteLimitKey,
      loginLimitKey
    ),
  ]);

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});
