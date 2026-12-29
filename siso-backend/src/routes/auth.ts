import { Hono } from "hono";
import {
  dummyVerifyPassword,
  hasPasswordHash,
  hashPassword,
  OAUTH_ONLY_PASSWORD_HASH,
  sha256Hex,
  verifyPassword,
} from "../lib/crypto.ts";
import { unlinkOwnerModelCalls } from "../lib/agent-costs.ts";
import { recordAuditEvent, requestOrigin } from "../lib/audit.ts";
import { avatarUrl, importGoogleAvatar } from "../lib/avatars.ts";
import {
  deviceNameFrom,
  listConnections,
  rememberDeviceName,
  revokeConnection,
} from "../lib/connections.ts";
import { verifyGoogleIdToken } from "../lib/google-oidc.ts";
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
  MAX_OAUTH_BODY_BYTES,
  readBoundedJson,
  validateCodeOnly,
  validateCredentials,
  validateDeleteAccountConfirmation,
  validateEmailOnly,
  validateGoogleAuth,
  validateProfileUpdate,
  validateResetPassword,
} from "../lib/validation.ts";
import { deleteAssetObjects } from "../lib/note-assets.ts";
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
  const origin = requestOrigin(c.req.raw);

  try {
    await c.env.DB.prepare(
      `INSERT INTO users (id, email, password_hash, email_verified, created_at, updated_at,
         signup_country, signup_city, signup_platform, signup_network)
       VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9)`
    )
      .bind(
        userId,
        validated.email,
        passwordHash,
        nowIso,
        nowIso,
        origin.country,
        origin.city,
        origin.platform,
        origin.network
      )
      .run();
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json({ error: "An account with this email already exists" }, 409);
    }
    throw error;
  }

  const username = await assignUsername(c.env.DB, userId, validated.email);
  await recordAuditEvent(c.env.DB, { event: "signup", method: "password", userId, origin });

  const session = await createSession(c.env.DB, userId, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
    deviceName: deviceNameFrom(c.req.raw),
  });

  const user: AuthUser = {
    id: userId,
    email: validated.email,
    username,
    avatarUrl: null,
    emailVerified: false,
    hasPassword: true,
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

  const origin = requestOrigin(c.req.raw);

  // Both failure paths do the same work (hash, rate-limit write, audit write) so timing does
  // not reveal whether the account exists. An unknown email is audited with no user and the
  // email itself is never stored.
  if (!userRow || !hasPasswordHash(userRow.password_hash)) {
    await dummyVerifyPassword(validated.password);
    await rateLimiter.consume(
      emailKey,
      RATE_LIMITS.loginEmailFailures.limit,
      RATE_LIMITS.loginEmailFailures.windowSeconds
    );
    await recordAuditEvent(c.env.DB, {
      event: "login_failed",
      method: "password",
      userId: userRow?.id ?? null,
      origin,
    });
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const isPasswordValid = await verifyPassword(validated.password, userRow.password_hash);
  if (!isPasswordValid) {
    await rateLimiter.consume(
      emailKey,
      RATE_LIMITS.loginEmailFailures.limit,
      RATE_LIMITS.loginEmailFailures.windowSeconds
    );
    await recordAuditEvent(c.env.DB, {
      event: "login_failed",
      method: "password",
      userId: userRow.id,
      origin,
    });
    return c.json({ error: "Invalid email or password" }, 401);
  }

  await rateLimiter.reset(emailKey);
  await recordAuditEvent(c.env.DB, {
    event: "login",
    method: "password",
    userId: userRow.id,
    origin,
  });

  const session = await createSession(c.env.DB, userRow.id, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
    deviceName: deviceNameFrom(c.req.raw),
  });

  const user: AuthUser = {
    id: userRow.id,
    email: userRow.email,
    // Accounts created before usernames were auto-assigned get theirs on first sign-in.
    username: userRow.username ?? (await assignUsername(c.env.DB, userRow.id, userRow.email)),
    avatarUrl: avatarUrl(c.env.ASSETS_BASE_URL, userRow.avatar_key),
    emailVerified: userRow.email_verified === 1,
    hasPassword: true,
    createdAt: userRow.created_at,
  };

  if (isBearerMode(c.req.raw)) {
    return c.json({ user, sessionToken: session.token, expiresAt: session.expiresAt }, 200);
  }

  c.header("Set-Cookie", buildSessionCookie(session.token, c.env.COOKIE_SECURE === "true"));
  return c.json({ user }, 200);
});

authRoutes.post("/google", async (c) => {
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const ip = getClientIp(c.req.raw);
  const ipKey = `google:ip:${await sha256Hex(ip)}`;

  const ipLimit = await rateLimiter.consume(
    ipKey,
    RATE_LIMITS.googleAuthIp.limit,
    RATE_LIMITS.googleAuthIp.windowSeconds
  );
  if (!ipLimit.allowed) {
    c.header("Retry-After", String(ipLimit.retryAfterSeconds));
    return c.json({ error: "Too many sign-in attempts. Please try again later." }, 429);
  }

  const parsed = await readBoundedJson(c.req.raw, MAX_OAUTH_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateGoogleAuth(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const verified = await verifyGoogleIdToken(validated.idToken, c.env.GOOGLE_WEB_CLIENT_ID);
  if (!verified.ok) {
    return c.json(
      { error: verified.error },
      verified.code === "provider_unavailable" ? 503 : 401
    );
  }

  const { identity } = verified;
  const nowIso = new Date().toISOString();
  const origin = requestOrigin(c.req.raw);
  let isNewUser = false;
  let newlyLinked = false;

  const loadUserByGoogleSub = async (): Promise<UserRow | null> => {
    const identityRow = await c.env.DB.prepare(
      "SELECT user_id, email FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?1"
    )
      .bind(identity.sub)
      .first<{ user_id: string; email: string | null }>();
    if (!identityRow) {
      return null;
    }

    const row = await c.env.DB.prepare(
      "SELECT id, email, password_hash, username, avatar_key, email_verified, created_at FROM users WHERE id = ?1"
    )
      .bind(identityRow.user_id)
      .first<UserRow>();
    if (!row) {
      return null;
    }

    if (row.email_verified === 0) {
      await c.env.DB.prepare("UPDATE users SET email_verified = 1, updated_at = ?1 WHERE id = ?2")
        .bind(nowIso, row.id)
        .run();
      row.email_verified = 1;
    }
    if (identityRow.email !== identity.email) {
      await c.env.DB.prepare(
        "UPDATE oauth_identities SET email = ?1 WHERE provider = 'google' AND provider_user_id = ?2"
      )
        .bind(identity.email, identity.sub)
        .run();
    }
    return row;
  };

  let userRow = await loadUserByGoogleSub();

  if (!userRow) {
    const existingByEmail = await c.env.DB.prepare(
      "SELECT id, email, password_hash, username, avatar_key, email_verified, created_at FROM users WHERE email = ?1"
    )
      .bind(identity.email)
      .first<UserRow>();

    if (existingByEmail) {
      // Auto-link verified Google identity to the existing local account.
      const identityId = crypto.randomUUID();
      if (existingByEmail.email_verified === 0) {
        // Pre-hijacking protection: an unverified account's password cannot be trusted once
        // the verified mailbox owner signs in via Google. Clear it and revoke stale sessions.
        try {
          await c.env.DB.batch([
            c.env.DB.prepare(
              "UPDATE users SET password_hash = ?1, email_verified = 1, updated_at = ?2 WHERE id = ?3"
            ).bind(OAUTH_ONLY_PASSWORD_HASH, nowIso, existingByEmail.id),
            c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(existingByEmail.id),
            c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(
              existingByEmail.id
            ),
            c.env.DB.prepare(
              `INSERT INTO oauth_identities (id, user_id, provider, provider_user_id, email, created_at)
               VALUES (?1, ?2, 'google', ?3, ?4, ?5)`
            ).bind(identityId, existingByEmail.id, identity.sub, identity.email, nowIso),
          ]);
          existingByEmail.password_hash = OAUTH_ONLY_PASSWORD_HASH;
          existingByEmail.email_verified = 1;
          userRow = existingByEmail;
          newlyLinked = true;
        } catch (error) {
          if (!isUniqueConstraintError(error)) {
            throw error;
          }
          userRow = await loadUserByGoogleSub();
        }
      } else {
        try {
          await c.env.DB.prepare(
            `INSERT INTO oauth_identities (id, user_id, provider, provider_user_id, email, created_at)
             VALUES (?1, ?2, 'google', ?3, ?4, ?5)`
          )
            .bind(identityId, existingByEmail.id, identity.sub, identity.email, nowIso)
            .run();
          userRow = existingByEmail;
          newlyLinked = true;
        } catch (error) {
          if (!isUniqueConstraintError(error)) {
            throw error;
          }
          userRow = await loadUserByGoogleSub();
        }
      }
    } else {
      const userId = crypto.randomUUID();
      const identityId = crypto.randomUUID();
      try {
        await c.env.DB.batch([
          c.env.DB.prepare(
            `INSERT INTO users (id, email, password_hash, email_verified, created_at, updated_at,
               signup_country, signup_city, signup_platform, signup_network)
             VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, ?8, ?9)`
          ).bind(
            userId,
            identity.email,
            OAUTH_ONLY_PASSWORD_HASH,
            nowIso,
            nowIso,
            origin.country,
            origin.city,
            origin.platform,
            origin.network
          ),
          c.env.DB.prepare(
            `INSERT INTO oauth_identities (id, user_id, provider, provider_user_id, email, created_at)
             VALUES (?1, ?2, 'google', ?3, ?4, ?5)`
          ).bind(identityId, userId, identity.sub, identity.email, nowIso),
        ]);
        isNewUser = true;
        userRow = {
          id: userId,
          email: identity.email,
          password_hash: OAUTH_ONLY_PASSWORD_HASH,
          username: null,
          avatar_key: null,
          email_verified: 1,
          created_at: nowIso,
        };
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error;
        }
        // Concurrent sign-in created the user or identity just before us; load it.
        userRow = await loadUserByGoogleSub();
      }
    }
  }

  if (!userRow) {
    return c.json({ error: "Unable to complete Google sign-in. Please try again." }, 409);
  }

  // Seed the Google profile photo into R2 only on initial sign-up or first link (when the user
  // has no avatar yet), so custom uploads or intentional photo removals are never overwritten.
  if ((isNewUser || newlyLinked) && !userRow.avatar_key && identity.picture) {
    const importedAvatarKey = await importGoogleAvatar(c.env.AVATARS, identity.picture);
    if (importedAvatarKey) {
      const updated = await c.env.DB.prepare(
        "UPDATE users SET avatar_key = ?1, updated_at = ?2 WHERE id = ?3 AND avatar_key IS NULL"
      )
        .bind(importedAvatarKey, new Date().toISOString(), userRow.id)
        .run();
      if (updated.meta.changes > 0) {
        userRow.avatar_key = importedAvatarKey;
      } else {
        try {
          await c.env.AVATARS.delete(importedAvatarKey);
        } catch {
          // Best-effort cleanup of unused avatar object if another request set one concurrently.
        }
      }
    }
  }

  const username = userRow.username ?? (await assignUsername(c.env.DB, userRow.id, userRow.email));
  await recordAuditEvent(c.env.DB, {
    event: isNewUser ? "signup" : newlyLinked ? "google_linked" : "login",
    method: "google",
    userId: userRow.id,
    origin,
  });

  const session = await createSession(c.env.DB, userRow.id, {
    ipAddress: ip === "unknown" ? null : ip,
    userAgent: c.req.header("User-Agent") ?? null,
    deviceName: deviceNameFrom(c.req.raw),
  });

  const user: AuthUser = {
    id: userRow.id,
    email: userRow.email,
    username,
    avatarUrl: avatarUrl(c.env.ASSETS_BASE_URL, userRow.avatar_key),
    emailVerified: userRow.email_verified === 1,
    hasPassword: hasPasswordHash(userRow.password_hash),
    createdAt: userRow.created_at,
  };

  const status = isNewUser ? 201 : 200;
  if (isBearerMode(c.req.raw)) {
    return c.json({ user, sessionToken: session.token, expiresAt: session.expiresAt }, status);
  }

  c.header("Set-Cookie", buildSessionCookie(session.token, c.env.COOKIE_SECURE === "true"));
  return c.json({ user }, status);
});

authRoutes.post("/logout", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const session = c.get("session");
  await revokeSessionById(c.env.DB, session.id);
  await recordAuditEvent(c.env.DB, {
    event: "logout",
    userId: c.get("user").id,
    origin: requestOrigin(c.req.raw),
  });

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});

authRoutes.post("/logout-all", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  await revokeAllUserSessions(c.env.DB, user.id);
  await recordAuditEvent(c.env.DB, {
    event: "logout_all",
    userId: user.id,
    origin: requestOrigin(c.req.raw),
  });

  if (c.get("authTransport") === "cookie") {
    c.header("Set-Cookie", buildClearSessionCookie(c.env.COOKIE_SECURE === "true"));
  }

  return c.body(null, 204);
});

/** The devices this account is signed in on (Profile → Connections). */
authRoutes.get("/sessions", requireAuth, async (c) => {
  const sessions = await listConnections(c.env.DB, c.get("user").id, c.get("session").id);
  return c.json({ sessions }, 200);
});

/** Signs one other device out. This device uses `/logout`, which also clears its cookie. */
authRoutes.delete("/sessions/:id", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  if (id === c.get("session").id) {
    return c.json({ error: "Use sign out for this device" }, 400);
  }
  if (!(await revokeConnection(c.env.DB, user.id, id))) {
    return c.json({ error: "Device not found" }, 404);
  }
  await recordAuditEvent(c.env.DB, {
    event: "session_revoked",
    userId: user.id,
    origin: requestOrigin(c.req.raw),
  });
  return c.body(null, 204);
});

authRoutes.get("/me", requireAuth, async (c) => {
  const user = c.get("user");
  // The apps call this on launch, which names sessions from before device names were sent.
  await rememberDeviceName(c.env.DB, c.get("session").id, deviceNameFrom(c.req.raw));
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

  const parsed = await readBoundedJson(c.req.raw, MAX_OAUTH_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateDeleteAccountConfirmation(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const userRow = await c.env.DB.prepare(
    "SELECT password_hash, avatar_key FROM users WHERE id = ?1"
  )
    .bind(user.id)
    .first<{ password_hash: string; avatar_key: string | null }>();

  if (!userRow) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (validated.kind === "password") {
    if (!hasPasswordHash(userRow.password_hash)) {
      return c.json({ error: "Confirm account deletion with Google sign-in" }, 400);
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
  } else {
    const verified = await verifyGoogleIdToken(
      validated.googleIdToken,
      c.env.GOOGLE_WEB_CLIENT_ID
    );
    if (!verified.ok) {
      if (verified.code === "provider_unavailable") {
        return c.json({ error: verified.error }, 503);
      }
      await rateLimiter.consume(
        deleteLimitKey,
        RATE_LIMITS.deleteEmailFailures.limit,
        RATE_LIMITS.deleteEmailFailures.windowSeconds
      );
      return c.json({ error: verified.error }, 401);
    }

    const linkedIdentity = await c.env.DB.prepare(
      "SELECT id FROM oauth_identities WHERE provider = 'google' AND provider_user_id = ?1 AND user_id = ?2"
    )
      .bind(verified.identity.sub, user.id)
      .first<{ id: string }>();
    if (!linkedIdentity) {
      await rateLimiter.consume(
        deleteLimitKey,
        RATE_LIMITS.deleteEmailFailures.limit,
        RATE_LIMITS.deleteEmailFailures.windowSeconds
      );
      return c.json({ error: "Google account does not match your signed-in account" }, 401);
    }
  }

  const { results: userConversations } = await c.env.DB.prepare(
    "SELECT id, user_a_id, user_b_id FROM conversations WHERE user_a_id = ?1 OR user_b_id = ?1"
  )
    .bind(user.id)
    .all<{ id: string; user_a_id: string; user_b_id: string }>();

  // Collected before the rows go (ON DELETE CASCADE): the R2 objects need their keys.
  const { results: noteAssetKeys } = await c.env.DB.prepare(
    "SELECT r2_key FROM note_assets WHERE user_id = ?1"
  )
    .bind(user.id)
    .all<{ r2_key: string }>();

  await c.env.DB.batch([
    c.env.DB.prepare(
      "DELETE FROM conversations WHERE user_a_id = ?1 OR user_b_id = ?1"
    ).bind(user.id),
    c.env.DB.prepare("DELETE FROM notes WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM agent_notes WHERE owner_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM reminders WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM email_tokens WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM oauth_identities WHERE user_id = ?1").bind(user.id),
    c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(user.id),
    // The account's event history goes with it; only the `account_deleted` row below remains.
    c.env.DB.prepare("DELETE FROM audit_events WHERE user_id = ?1").bind(user.id),
    // What its agents' model calls cost stays in the totals, without the owner or chat.
    unlinkOwnerModelCalls(c.env.DB, user.id),
    // The account's AI agents are bot accounts of their own: they go first, with their persona.
    c.env.DB.prepare(
      "DELETE FROM users WHERE is_agent = 1 AND id IN (SELECT user_id FROM agents WHERE owner_id = ?1)"
    ).bind(user.id),
    c.env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(user.id),
    c.env.DB.prepare(
      "DELETE FROM rate_limits WHERE key IN (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"
    ).bind(
      deleteLimitKey,
      loginLimitKey,
      `reset:email:${emailHash}`,
      `forgot:email:${emailHash}`,
      `verify:user:${user.id}`,
      `resend-verify:user:${user.id}`,
      `profile:user:${user.id}`,
      `avatar:user:${user.id}`,
      `user-search:user:${user.id}`,
      `direct-chat:user:${user.id}`
    ),
  ]);
  await recordAuditEvent(c.env.DB, {
    event: "account_deleted",
    userId: user.id,
    origin: requestOrigin(c.req.raw),
  });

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

  await deleteAssetObjects(
    c.env.NOTE_FILES,
    noteAssetKeys.map((row) => row.r2_key)
  );

  if (userRow.avatar_key) {
    try {
      await c.env.AVATARS.delete(userRow.avatar_key);
    } catch (error) {
      logEmailFailure("avatar_delete_on_account_delete_failed", error);
    }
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
  await recordAuditEvent(c.env.DB, {
    event: "password_reset",
    userId: userRow.id,
    origin: requestOrigin(c.req.raw),
  });

  return c.body(null, 204);
});
