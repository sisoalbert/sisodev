/**
 * The monthly limit on what a user's AI agents may cost (docs/agents.md, Monthly limit). Months
 * are calendar months in UTC. Spending is added after each reply (lib/agent-costs.ts), so the
 * reply that crosses the limit still goes out and the next one is refused.
 */
import { sendEmail } from "./email.ts";
import { aiLimitEmail } from "./email-templates.ts";

/** For every user an admin has not given their own limit. */
export const DEFAULT_AI_LIMIT_CENTS = 50;
export const MAX_AI_LIMIT_CENTS = 100_000;

export type AiUsage = {
  /** The limit that applies, in US cents. */
  limitCents: number;
  /** Set by an admin for this user, rather than the default. */
  isCustomLimit: boolean;
  /** USD spent this month. */
  spent: number;
};

/** `2026-12` in UTC. */
export function aiMonth(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** `1 January`: the day the next month's allowance starts. */
export function aiLimitResetDay(now: Date): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `1 ${new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(next)}`;
}

export function toAiUsage(row: { ai_limit_cents: number | null; ai_spent: number }): AiUsage {
  return {
    limitCents: row.ai_limit_cents ?? DEFAULT_AI_LIMIT_CENTS,
    isCustomLimit: row.ai_limit_cents !== null,
    spent: row.ai_spent,
  };
}

/** This month's limit and spending, or null when the user does not exist. */
export async function loadAiUsage(
  db: D1Database,
  userId: string,
  now: Date
): Promise<AiUsage | null> {
  const row = await db
    .prepare(
      `SELECT u.ai_limit_cents, COALESCE(s.cost, 0) AS ai_spent
         FROM users u LEFT JOIN user_ai_spend s ON s.user_id = u.id AND s.month = ?2
        WHERE u.id = ?1`
    )
    .bind(userId, aiMonth(now))
    .first<{ ai_limit_cents: number | null; ai_spent: number }>();
  return row ? toAiUsage(row) : null;
}

export async function isOverAiLimit(db: D1Database, userId: string, now: Date): Promise<boolean> {
  const usage = await loadAiUsage(db, userId, now);
  return usage !== null && usage.spent * 100 >= usage.limitCents;
}

/**
 * Emails the user once when this month's spending has reached their limit. Safe to call after
 * every reply: the conditional UPDATE lets one caller through, and a failed send is released so
 * the next message tries again. Like reminders, only verified addresses are emailed,
 * and nobody is when an admin has turned their AI replies off with a limit of $0. Never throws.
 */
export async function emailIfAiLimitReached(
  env: Parameters<typeof sendEmail>[0] & { DB: D1Database },
  userId: string,
  now: Date
): Promise<void> {
  const month = aiMonth(now);
  try {
    const claimed = await env.DB.prepare(
      `UPDATE user_ai_spend SET limit_email_at = ?3
        WHERE user_id = ?1 AND month = ?2 AND limit_email_at IS NULL
          AND EXISTS (SELECT 1 FROM users u
                       WHERE u.id = ?1 AND u.email_verified = 1
                         AND COALESCE(u.ai_limit_cents, ?4) > 0
                         AND user_ai_spend.cost * 100 >= COALESCE(u.ai_limit_cents, ?4))
        RETURNING (SELECT email FROM users WHERE id = ?1) AS email,
                  (SELECT COALESCE(ai_limit_cents, ?4) FROM users WHERE id = ?1) AS limit_cents`
    )
      .bind(userId, month, now.toISOString(), DEFAULT_AI_LIMIT_CENTS)
      .first<{ email: string; limit_cents: number }>();
    if (!claimed) {
      return;
    }
    try {
      await sendEmail(
        env,
        aiLimitEmail({
          to: claimed.email,
          limitCents: claimed.limit_cents,
          resetDay: aiLimitResetDay(now),
        })
      );
    } catch (error) {
      await env.DB.prepare(
        "UPDATE user_ai_spend SET limit_email_at = NULL WHERE user_id = ?1 AND month = ?2"
      )
        .bind(userId, month)
        .run();
      throw error;
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "ai_limit_email_failed",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }
}

/**
 * Sets a user's own limit, or null for the default. If that puts them back under the limit, the
 * email can go out again when they reach the new one. Returns their usage, or null if not found.
 */
export async function setAiLimit(
  db: D1Database,
  userId: string,
  limitCents: number | null,
  now: Date
): Promise<AiUsage | null> {
  const month = aiMonth(now);
  const [updated, , usage] = await db.batch([
    db
      .prepare("UPDATE users SET ai_limit_cents = ?2, updated_at = ?3 WHERE id = ?1 AND is_agent = 0")
      .bind(userId, limitCents, now.toISOString()),
    db
      .prepare(
        "UPDATE user_ai_spend SET limit_email_at = NULL WHERE user_id = ?1 AND month = ?2 AND cost * 100 < ?3"
      )
      .bind(userId, month, limitCents ?? DEFAULT_AI_LIMIT_CENTS),
    db
      .prepare(
        `SELECT u.ai_limit_cents, COALESCE(s.cost, 0) AS ai_spent
           FROM users u LEFT JOIN user_ai_spend s ON s.user_id = u.id AND s.month = ?2
          WHERE u.id = ?1`
      )
      .bind(userId, month),
  ]);
  if ((updated.meta.changes ?? 0) === 0) {
    return null;
  }
  return toAiUsage(usage.results[0] as { ai_limit_cents: number | null; ai_spent: number });
}
