export type RateLimitStatus = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export interface RateLimiter {
  check(key: string, limit: number): Promise<RateLimitStatus>;
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitStatus>;
  reset(key: string): Promise<void>;
}

export const RATE_LIMITS = {
  registerIp: { limit: 5, windowSeconds: 15 * 60 },
  loginIp: { limit: 20, windowSeconds: 15 * 60 },
  googleAuthIp: { limit: 20, windowSeconds: 15 * 60 },
  loginEmailFailures: { limit: 5, windowSeconds: 15 * 60 },
  deleteEmailFailures: { limit: 5, windowSeconds: 15 * 60 },
  forgotPasswordIp: { limit: 10, windowSeconds: 15 * 60 },
  forgotPasswordEmail: { limit: 3, windowSeconds: 60 * 60 },
  resetPasswordIp: { limit: 20, windowSeconds: 15 * 60 },
  resetPasswordEmailFailures: { limit: 5, windowSeconds: 15 * 60 },
  resendVerificationUser: { limit: 3, windowSeconds: 15 * 60 },
  verifyEmailUserFailures: { limit: 10, windowSeconds: 15 * 60 },
  updateProfileUser: { limit: 20, windowSeconds: 60 * 60 },
  updateAvatarUser: { limit: 20, windowSeconds: 60 * 60 },
  uploadNoteAssetUser: { limit: 120, windowSeconds: 15 * 60 },
  userSearch: { limit: 60, windowSeconds: 60 },
  openDirectChat: { limit: 30, windowSeconds: 60 },
  wsUpgradeFailIp: { limit: 30, windowSeconds: 60 },
  aiSummariseUser: { limit: 20, windowSeconds: 15 * 60 },
  aiHandwritingUser: { limit: 30, windowSeconds: 15 * 60 },
  registerPushDeviceUser: { limit: 30, windowSeconds: 60 * 60 },
  testNotificationUser: { limit: 10, windowSeconds: 60 * 60 },
  createAgentUser: { limit: 10, windowSeconds: 60 * 60 },
  connectMcpUser: { limit: 20, windowSeconds: 15 * 60 },
  voiceMessageUser: { limit: 60, windowSeconds: 15 * 60 },
  agentReplyUser: { limit: 60, windowSeconds: 15 * 60 },
} as const;

/**
 * D1-backed strongly consistent fixed-window rate limiter.
 * Abstracted behind RateLimiter so it can be swapped to Durable Objects later
 * without changing route handlers.
 */
export class D1RateLimiter implements RateLimiter {
  constructor(private readonly db: D1Database) {}

  async check(key: string, limit: number): Promise<RateLimitStatus> {
    const now = Math.floor(Date.now() / 1000);
    const row = await this.db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .bind(key)
      .first<{ count: number; reset_at: number }>();

    if (!row || row.reset_at <= now) {
      return { allowed: true, remaining: limit, retryAfterSeconds: 0 };
    }

    if (row.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, row.reset_at - now),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, limit - row.count),
      retryAfterSeconds: 0,
    };
  }

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitStatus> {
    const now = Math.floor(Date.now() / 1000);
    const nextResetAt = now + windowSeconds;

    // The DO UPDATE only runs while the window is over or the count is still under the limit.
    // Once a key is at its limit the statement matches nothing, so a rejected request writes no
    // rows (the table and its reset_at index would otherwise cost 2 rows written per rejection,
    // which let one looping client burn the whole free-plan D1 write budget; see
    // docs/email-auth.md, Rate Limiting).
    const row = await this.db
      .prepare(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?1, 1, ?2)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE
             WHEN rate_limits.reset_at <= ?3 THEN 1
             ELSE rate_limits.count + 1
           END,
           reset_at = CASE
             WHEN rate_limits.reset_at <= ?3 THEN excluded.reset_at
             ELSE rate_limits.reset_at
           END
         WHERE rate_limits.reset_at <= ?3 OR rate_limits.count < ?4
         RETURNING count, reset_at`
      )
      .bind(key, nextResetAt, now, limit)
      .first<{ count: number; reset_at: number }>();

    if (row) {
      return {
        allowed: true,
        remaining: Math.max(0, limit - row.count),
        retryAfterSeconds: 0,
      };
    }

    // Over the limit: read-only lookup for Retry-After.
    const current = await this.db
      .prepare("SELECT reset_at FROM rate_limits WHERE key = ?1")
      .bind(key)
      .first<{ reset_at: number }>();
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, (current?.reset_at ?? nextResetAt) - now),
    };
  }

  async reset(key: string): Promise<void> {
    await this.db.prepare("DELETE FROM rate_limits WHERE key = ?").bind(key).run();
  }
}
