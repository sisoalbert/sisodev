import {
  MAX_USERNAME_LENGTH,
  MIN_USERNAME_LENGTH,
  RESERVED_USERNAMES,
} from "./validation.ts";

const MAX_ATTEMPTS = 12;

export function isUniqueConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return message.includes("unique constraint") || message.includes("sqlite_constraint_unique");
}

/**
 * Turns the part of an email before the `@` into a valid username stem: lowercase letters,
 * digits and underscores only. `Jane.Doe+news@x.com` becomes `jane_doe_news`.
 */
export function usernameStemFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "";
  return local
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_USERNAME_LENGTH);
}

function randomDigits(count: number): string {
  const values = crypto.getRandomValues(new Uint32Array(count));
  return Array.from(values, (value) => String(value % 10)).join("");
}

/**
 * Candidate usernames in order of preference: the plain stem first, then the stem with a random
 * numeric suffix that grows with each attempt (`testing`, `testing482`, `testing7391`, ...).
 */
export function usernameCandidate(stem: string, attempt: number): string {
  const base = stem.length >= MIN_USERNAME_LENGTH ? stem : "user";

  if (attempt === 0 && !RESERVED_USERNAMES.has(base) && base === stem) {
    return base;
  }

  const digits = Math.min(3 + Math.floor(attempt / 3), 6);
  return `${base.slice(0, MAX_USERNAME_LENGTH - digits)}${randomDigits(digits)}`;
}

/**
 * Gives a user without a username one derived from their email, retrying with random suffixes
 * on collisions (the unique index decides, so this is safe under concurrent sign-ups). Always
 * returns a username: if every attempt collides, it falls back to one built from the user id.
 */
export async function assignUsername(
  db: D1Database,
  userId: string,
  email: string
): Promise<string> {
  const stem = usernameStemFromEmail(email);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const candidate = usernameCandidate(stem, attempt);
    try {
      const result = await db
        .prepare("UPDATE users SET username = ?1, updated_at = ?2 WHERE id = ?3 AND username IS NULL")
        .bind(candidate, new Date().toISOString(), userId)
        .run();
      if (result.meta.changes === 0) {
        break; // someone else already set one; read it below
      }
      return candidate;
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        throw error;
      }
    }
  }

  const existing = await db
    .prepare("SELECT username FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ username: string | null }>();
  if (existing?.username) {
    return existing.username;
  }

  const fallback = `user_${userId.replace(/-/g, "").slice(0, 12)}`;
  await db
    .prepare("UPDATE users SET username = ?1, updated_at = ?2 WHERE id = ?3")
    .bind(fallback, new Date().toISOString(), userId)
    .run();
  return fallback;
}
