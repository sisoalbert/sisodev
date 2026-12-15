import { Hono } from "hono";
import {
  dummyVerifyPassword,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../lib/crypto.ts";
import { avatarUrl } from "../lib/avatars.ts";
import { assignUsername, isUniqueConstraintError } from "../lib/usernames.ts";
import { sendEmail } from "../lib/email.ts";
import { passwordResetEmail, verificationEmail } from "../lib/email-templates.ts";
import { consumeEmailToken, createEmailToken } from "../lib/email-tokens.ts";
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
  validateCodeOnly,
  validateCredentials,
  validateEmailOnly,
  validatePasswordConfirmation,
  validateProfileUpdate,
  validateResetPassword,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

const FORGOT_PASSWORD_MESSAGE =
  "If an account exists for that email, we sent a password reset code.";
const INVALID_CODE_MESSAGE = "Invalid or expired code";

function logEmailFailure(event: string, error: unknown): void {
  console.error(
    JSON.stringify({
      event,
      message: error instanceof Error ? error.message : "unknown_error",
    })
  );
}

async function sendVerificationCode(env: Cloudflare.Env, userId: string, email: string) {
  const code = await createEmailToken(env.DB, userId, "verify_email");
  await sendEmail(env, verificationEmail({ to: email, code }));
}

async function sendPasswordResetCodeIfUserExists(env: Cloudflare.Env, email: string) {
  const userRow = await env.DB.prepare("SELECT id FROM users WHERE email = ?1")
    .bind(email)
    .first<{ id: string }>();
  if (!userRow) {
    return;
  }
  const code = await createEmailToken(env.DB, userRow.id, "reset_password");
  await sendEmail(env, passwordResetEmail({ to: email, code }));
}

function getClientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP")?.trim() || "unknown";
}

function isBearerMode(request: Request): boolean {
  return request.headers.get("X-Auth-Mode")?.trim().toLowerCase() === "bearer";
}

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  username: string | null;
  avatar_key: string | null;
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

  const username = await assignUsername(c.env.DB, userId, validated.email);

  const session = await createSession(c.env.DB, userId, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
  });

  const user: AuthUser = {
    id: userId,
    email: validated.email,
    username,
    avatarUrl: null,
    emailVerified: false,
    createdAt: nowIso,
  };

  // Registration must not fail because of the email provider; the user can resend the code.
  try {
    await sendVerificationCode(c.env, userId, validated.email);
  } catch (error) {
    logEmailFailure("verification_email_failed", error);
  }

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
    "SELECT id, email, password_hash, username, avatar_key, email_verified, created_at FROM users WHERE email = ?1"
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
    // Accounts created before usernames were auto-assigned get theirs on first sign-in.
    username: userRow.username ?? (await assignUsername(c.env.DB, userRow.id, userRow.email)),
    avatarUrl: avatarUrl(c.env.ASSETS_BASE_URL, userRow.avatar_key),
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

authRoutes.get("/me", requireAuth, async (c) => {
  const user = c.get("user");
  if (user.username) {
    return c.json({ user }, 200);
  }
  // Legacy accounts without a username get one derived from their email.
  const username = await assignUsername(c.env.DB, user.id, user.email);
  return c.json({ user: { ...user, username } }, 200);
});

authRoutes.patch("/me", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateProfileUpdate(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limit = await rateLimiter.consume(
    `profile:user:${user.id}`,
    RATE_LIMITS.updateProfileUser.limit,
    RATE_LIMITS.updateProfileUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many profile updates. Please try again later." }, 429);
  }

  try {
    await c.env.DB.prepare("UPDATE users SET username = ?1, updated_at = ?2 WHERE id = ?3")
      .bind(validated.username, new Date().toISOString(), user.id)
      .run();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json({ error: "That username is already taken" }, 409);
    }
    throw error;
  }

  return c.json({ user: { ...user, username: validated.username } }, 200);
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

  const avatarRow = await c.env.DB.prepare("SELECT avatar_key FROM users WHERE id = ?1")
    .bind(user.id)
    .first<{ avatar_key: string | null }>();

  const { results: userConversations } = await c.env.DB.prepare(
    "SELECT id, user_a_id, user_b_id FROM conversations WHERE user_a_id = ?1 OR user_b_id = ?1"
  )
    .bind(user.id)
    .all<{ id: string; user_a_id: string; user_b_id: string }>();

  await c.env.DB.batch([
    c.env.DB.prepare(
      "DELETE FROM conversations WHERE user_a_id = ?1 OR user_b_id = ?1"
    ).bind(user.id),
    c.env.DB.prepare("DELETE FROM notes WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM reminders WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM rate_limits WHERE key IN (?1, ?2)").bind(
      deleteLimitKey,
      loginLimitKey
    ),
  ]);

  if (userConversations.length > 0) {
    await Promise.allSettled(
      userConversations.flatMap((conv) => {
        const peerId = conv.user_a_id === user.id ? conv.user_b_id : conv.user_a_id;
        return [
          c.env.CHAT_ROOMS.getByName(conv.id).purgeRoom(),
          c.env.USER_INBOXES.getByName(peerId).notify({
            type: "conversation.deleted",
            conversationId: conv.id,
          }),
        ];
      })
    );
  }
  await Promise.allSettled([c.env.USER_INBOXES.getByName(user.id).purgeInbox()]);

  if (avatarRow?.avatar_key) {
    await c.env.AVATARS.delete(avatarRow.avatar_key);
  }

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});

authRoutes.post("/verify-email", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  if (user.emailVerified) {
    return c.json({ user }, 200);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limitKey = `verify:user:${user.id}`;
  const limitStatus = await rateLimiter.check(limitKey, RATE_LIMITS.verifyEmailUserFailures.limit);
  if (!limitStatus.allowed) {
    c.header("Retry-After", String(limitStatus.retryAfterSeconds));
    return c.json({ error: "Too many failed attempts. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateCodeOnly(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const isCodeValid = await consumeEmailToken(c.env.DB, user.id, "verify_email", validated.code);
  if (!isCodeValid) {
    await rateLimiter.consume(
      limitKey,
      RATE_LIMITS.verifyEmailUserFailures.limit,
      RATE_LIMITS.verifyEmailUserFailures.windowSeconds
    );
    return c.json({ error: INVALID_CODE_MESSAGE }, 400);
  }

  await c.env.DB.prepare("UPDATE users SET email_verified = 1, updated_at = ?1 WHERE id = ?2")
    .bind(new Date().toISOString(), user.id)
    .run();
  await rateLimiter.reset(limitKey);

  return c.json({ user: { ...user, emailVerified: true } }, 200);
});

authRoutes.post("/resend-verification", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  if (user.emailVerified) {
    return c.json({ error: "Email is already verified" }, 409);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limitStatus = await rateLimiter.consume(
    `resend-verify:user:${user.id}`,
    RATE_LIMITS.resendVerificationUser.limit,
    RATE_LIMITS.resendVerificationUser.windowSeconds
  );
  if (!limitStatus.allowed) {
    c.header("Retry-After", String(limitStatus.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please try again later." }, 429);
  }

  try {
    await sendVerificationCode(c.env, user.id, user.email);
  } catch (error) {
    logEmailFailure("verification_email_failed", error);
    return c.json({ error: "We couldn't send the email. Please try again." }, 502);
  }

  return c.body(null, 204);
});

authRoutes.post("/forgot-password", async (c) => {
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ip = getClientIp(c.req.raw);

  const ipLimit = await rateLimiter.consume(
    `forgot:ip:${await sha256Hex(ip)}`,
    RATE_LIMITS.forgotPasswordIp.limit,
    RATE_LIMITS.forgotPasswordIp.windowSeconds
  );
  if (!ipLimit.allowed) {
    c.header("Retry-After", String(ipLimit.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateEmailOnly(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  // Counted whether or not the account exists, so the limit reveals nothing.
  const emailLimit = await rateLimiter.consume(
    `forgot:email:${await sha256Hex(validated.email)}`,
    RATE_LIMITS.forgotPasswordEmail.limit,
    RATE_LIMITS.forgotPasswordEmail.windowSeconds
  );
  if (!emailLimit.allowed) {
    c.header("Retry-After", String(emailLimit.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please try again later." }, 429);
  }

  // The user lookup and email send run after the response so that response time does not
  // reveal whether the account exists.
  c.executionCtx.waitUntil(
    sendPasswordResetCodeIfUserExists(c.env, validated.email).catch((error) =>
      logEmailFailure("password_reset_email_failed", error)
    )
  );

  return c.json({ message: FORGOT_PASSWORD_MESSAGE }, 202);
});

authRoutes.post("/reset-password", async (c) => {
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ip = getClientIp(c.req.raw);

  const ipLimit = await rateLimiter.consume(
    `reset:ip:${await sha256Hex(ip)}`,
    RATE_LIMITS.resetPasswordIp.limit,
    RATE_LIMITS.resetPasswordIp.windowSeconds
  );
  if (!ipLimit.allowed) {
    c.header("Retry-After", String(ipLimit.retryAfterSeconds));
    return c.json({ error: "Too many requests. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateResetPassword(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const emailHash = await sha256Hex(validated.email);
  const resetLimitKey = `reset:email:${emailHash}`;
  const emailLimit = await rateLimiter.check(
    resetLimitKey,
    RATE_LIMITS.resetPasswordEmailFailures.limit
  );
  if (!emailLimit.allowed) {
    c.header("Retry-After", String(emailLimit.retryAfterSeconds));
    return c.json({ error: "Too many failed attempts. Please try again later." }, 429);
  }

  const userRow = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?1")
    .bind(validated.email)
    .first<{ id: string }>();

  const isCodeValid = userRow
    ? await consumeEmailToken(c.env.DB, userRow.id, "reset_password", validated.code)
    : false;

  if (!userRow || !isCodeValid) {
    // Same response for unknown email, wrong code and expired code.
    await rateLimiter.consume(
      resetLimitKey,
      RATE_LIMITS.resetPasswordEmailFailures.limit,
      RATE_LIMITS.resetPasswordEmailFailures.windowSeconds
    );
    return c.json({ error: INVALID_CODE_MESSAGE }, 400);
  }

  const passwordHash = await hashPassword(validated.newPassword);

  // Receiving the code proves control of the mailbox, so the email is marked verified.
  // All sessions are revoked so a stolen session cannot outlive the reset.
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE users SET password_hash = ?1, email_verified = 1, updated_at = ?2 WHERE id = ?3"
    ).bind(passwordHash, new Date().toISOString(), userRow.id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userRow.id),
    c.env.DB.prepare("DELETE FROM rate_limits WHERE key IN (?1, ?2)").bind(
      resetLimitKey,
      `login:email:${emailHash}`
    ),
  ]);

  return c.body(null, 204);
});
