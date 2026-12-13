import { constantTimeEqualStrings, generateNumericCode, sha256Hex } from "./crypto.ts";

export type EmailTokenPurpose = "verify_email" | "reset_password";

export const EMAIL_TOKEN_TTL_SECONDS: Record<EmailTokenPurpose, number> = {
  verify_email: 30 * 60,
  reset_password: 15 * 60,
};

/** Wrong guesses allowed per issued code before it is invalidated. */
export const EMAIL_TOKEN_MAX_ATTEMPTS = 5;

function hashCode(purpose: EmailTokenPurpose, userId: string, code: string): Promise<string> {
  return sha256Hex(`${purpose}:${userId}:${code}`);
}

/**
 * Issues a fresh one-time code, replacing any existing code for the same user and purpose.
 * Returns the plaintext code (to be emailed); only its hash is stored.
 */
export async function createEmailToken(
  db: D1Database,
  userId: string,
  purpose: EmailTokenPurpose
): Promise<string> {
  const code = generateNumericCode();
  const codeHash = await hashCode(purpose, userId, code);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EMAIL_TOKEN_TTL_SECONDS[purpose] * 1000);

  await db
    .prepare(
      `INSERT INTO email_tokens (id, user_id, purpose, code_hash, attempts, expires_at, created_at)
       VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)
       ON CONFLICT(user_id, purpose) DO UPDATE SET
         id = excluded.id,
         code_hash = excluded.code_hash,
         attempts = 0,
         expires_at = excluded.expires_at,
         created_at = excluded.created_at`
    )
    .bind(crypto.randomUUID(), userId, purpose, codeHash, expiresAt.toISOString(), now.toISOString())
    .run();

  return code;
}

/**
 * Checks a submitted code and consumes it on success (single use).
 *
 * The attempt counter is incremented before the comparison so concurrent guesses are still
 * counted; once it exceeds EMAIL_TOKEN_MAX_ATTEMPTS the code is deleted and a new one must
 * be requested.
 */
export async function consumeEmailToken(
  db: D1Database,
  userId: string,
  purpose: EmailTokenPurpose,
  code: string
): Promise<boolean> {
  const row = await db
    .prepare("SELECT id, code_hash, expires_at FROM email_tokens WHERE user_id = ?1 AND purpose = ?2")
    .bind(userId, purpose)
    .first<{ id: string; code_hash: string; expires_at: string }>();

  if (!row) {
    return false;
  }

  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    await db.prepare("DELETE FROM email_tokens WHERE id = ?1").bind(row.id).run();
    return false;
  }

  const bumped = await db
    .prepare("UPDATE email_tokens SET attempts = attempts + 1 WHERE id = ?1 RETURNING attempts")
    .bind(row.id)
    .first<{ attempts: number }>();

  if (!bumped || bumped.attempts > EMAIL_TOKEN_MAX_ATTEMPTS) {
    await db.prepare("DELETE FROM email_tokens WHERE id = ?1").bind(row.id).run();
    return false;
  }

  const submittedHash = await hashCode(purpose, userId, code);
  if (!constantTimeEqualStrings(submittedHash, row.code_hash)) {
    return false;
  }

  // The DELETE is the commit point: only one concurrent request can consume the code.
  const deleted = await db
    .prepare("DELETE FROM email_tokens WHERE id = ?1 RETURNING id")
    .bind(row.id)
    .first<{ id: string }>();

  return deleted !== null;
}
