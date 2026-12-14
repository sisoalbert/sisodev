import { Hono } from "hono";
import { avatarUrl } from "../lib/avatars.ts";
import { nextLexPrefix, type PeerUser } from "../lib/chats.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import { MAX_EMAIL_LENGTH, MAX_USERNAME_LENGTH } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

const MIN_USERNAME_SEARCH_LENGTH = 2;
const MAX_SEARCH_RESULTS = 20;
const USERNAME_QUERY_REGEX = /^[a-z0-9_]+$/;
const EXACT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type UserSearchRow = {
  id: string;
  username: string | null;
  avatar_key: string | null;
};

function toPeerUser(row: UserSearchRow, assetsBaseUrl: string): PeerUser {
  return {
    id: row.id,
    username: row.username ?? "user",
    avatarUrl: avatarUrl(assetsBaseUrl, row.avatar_key),
  };
}

export const usersRoutes = new Hono<AppEnv>();

usersRoutes.use("*", noStoreMiddleware);
usersRoutes.use("*", requireAuth);

/**
 * Finds other users without exposing email addresses:
 * - Queries containing `@` after index 0 perform an exact normalized email lookup.
 * - Plain queries or `@handle` queries perform an index-backed username prefix search (min 2 chars).
 */
usersRoutes.get("/search", async (c) => {
  const currentUser = c.get("user");
  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limitStatus = await rateLimiter.consume(
    `user-search:user:${currentUser.id}`,
    RATE_LIMITS.userSearch.limit,
    RATE_LIMITS.userSearch.windowSeconds
  );
  if (!limitStatus.allowed) {
    c.header("Retry-After", String(limitStatus.retryAfterSeconds));
    return c.json({ error: "Too many search requests. Please wait a moment." }, 429);
  }

  const rawQuery = (c.req.query("q") ?? "").trim().toLowerCase();
  if (!rawQuery) {
    return c.json({ users: [] }, 200);
  }

  const atIndex = rawQuery.indexOf("@");
  const isEmailLookup = atIndex > 0;

  if (isEmailLookup) {
    if (rawQuery.length > MAX_EMAIL_LENGTH || !EXACT_EMAIL_REGEX.test(rawQuery)) {
      return c.json({ users: [] }, 200);
    }

    const row = await c.env.DB.prepare(
      `SELECT id, username, avatar_key
       FROM users
       WHERE email = ?1 AND id != ?2
       LIMIT 1`
    )
      .bind(rawQuery, currentUser.id)
      .first<UserSearchRow>();

    return c.json(
      { users: row ? [toPeerUser(row, c.env.ASSETS_BASE_URL)] : [] },
      200
    );
  }

  const prefix = rawQuery.startsWith("@") ? rawQuery.slice(1) : rawQuery;
  if (
    prefix.length < MIN_USERNAME_SEARCH_LENGTH ||
    prefix.length > MAX_USERNAME_LENGTH ||
    !USERNAME_QUERY_REGEX.test(prefix)
  ) {
    return c.json({ users: [] }, 200);
  }

  const upperBound = nextLexPrefix(prefix);
  const { results } = await c.env.DB.prepare(
    `SELECT id, username, avatar_key
     FROM users
     WHERE username >= ?1 AND username < ?2 AND id != ?3
     ORDER BY username ASC
     LIMIT ?4`
  )
    .bind(prefix, upperBound, currentUser.id, MAX_SEARCH_RESULTS)
    .all<UserSearchRow>();

  return c.json(
    { users: results.map((row) => toPeerUser(row, c.env.ASSETS_BASE_URL)) },
    200
  );
});
