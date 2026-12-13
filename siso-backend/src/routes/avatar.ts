import { Hono } from "hono";
import {
  AVATAR_CACHE_CONTROL,
  AVATAR_FILE_PATTERN,
  avatarUrl,
  contentTypeForAvatarFile,
  newAvatarKey,
} from "../lib/avatars.ts";
import { detectImageType } from "../lib/images.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import { MAX_AVATAR_BYTES, readBoundedBytes } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

/** Authenticated avatar management: `PUT` uploads (or replaces) the photo, `DELETE` removes it. */
export const avatarRoutes = new Hono<AppEnv>();

avatarRoutes.use("*", noStoreMiddleware);
avatarRoutes.use("*", requireAuth);

avatarRoutes.put("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const body = await readBoundedBytes(c.req.raw, MAX_AVATAR_BYTES);
  if (!body.ok) {
    return c.json({ error: body.error }, body.status);
  }

  // The declared Content-Type is never trusted: the real format comes from the magic bytes.
  const contentType = detectImageType(body.bytes);
  if (!contentType) {
    return c.json({ error: "Avatar must be a JPEG, PNG or WebP image" }, 400);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limit = await rateLimiter.consume(
    `avatar:user:${user.id}`,
    RATE_LIMITS.updateAvatarUser.limit,
    RATE_LIMITS.updateAvatarUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many avatar updates. Please try again later." }, 429);
  }

  const previous = await c.env.DB.prepare("SELECT avatar_key FROM users WHERE id = ?1")
    .bind(user.id)
    .first<{ avatar_key: string | null }>();

  const key = newAvatarKey(contentType);
  await c.env.AVATARS.put(key, body.bytes, {
    httpMetadata: { contentType, cacheControl: AVATAR_CACHE_CONTROL },
  });

  await c.env.DB.prepare("UPDATE users SET avatar_key = ?1, updated_at = ?2 WHERE id = ?3")
    .bind(key, new Date().toISOString(), user.id)
    .run();

  if (previous?.avatar_key) {
    await c.env.AVATARS.delete(previous.avatar_key);
  }

  return c.json({ user: { ...user, avatarUrl: avatarUrl(c.env.ASSETS_BASE_URL, key) } }, 200);
});

avatarRoutes.delete("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const previous = await c.env.DB.prepare("SELECT avatar_key FROM users WHERE id = ?1")
    .bind(user.id)
    .first<{ avatar_key: string | null }>();

  await c.env.DB.prepare("UPDATE users SET avatar_key = NULL, updated_at = ?1 WHERE id = ?2")
    .bind(new Date().toISOString(), user.id)
    .run();

  if (previous?.avatar_key) {
    await c.env.AVATARS.delete(previous.avatar_key);
  }

  return c.json({ user: { ...user, avatarUrl: null } }, 200);
});

/**
 * Public, unauthenticated reads for the assets domain (`GET /avatars/<file>`). Keys are random
 * and unguessable, and every upload gets a new one, so responses are cached for a year.
 */
export const avatarAssetRoutes = new Hono<AppEnv>();

avatarAssetRoutes.get("/:file", async (c) => {
  const file = c.req.param("file");
  const contentType = AVATAR_FILE_PATTERN.test(file) ? contentTypeForAvatarFile(file) : null;
  if (!contentType) {
    return c.json({ error: "Not found" }, 404);
  }

  const object = await c.env.AVATARS.get(`avatars/${file}`);
  if (!object) {
    return c.json({ error: "Not found" }, 404);
  }

  return c.body(object.body, 200, {
    "Content-Type": contentType,
    "Cache-Control": AVATAR_CACHE_CONTROL,
    ETag: object.httpEtag,
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
});
