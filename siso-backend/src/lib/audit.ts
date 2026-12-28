/**
 * Account visibility: where a request came from (coarse location, platform, network) and an
 * append-only log of security-relevant account events in D1 (`audit_events`).
 *
 * Only coarse data is kept: country, city, platform and the network owner (e.g. "Google LLC").
 * Never raw IP addresses, emails, passwords or tokens. Writes are best-effort: an audit failure
 * is logged and never fails the request that triggered it.
 */

export type AuditEvent =
  | "signup"
  | "login"
  | "login_failed"
  | "google_linked"
  | "logout"
  | "logout_all"
  // Signed another device out from Profile → Connections.
  | "session_revoked"
  | "password_reset"
  | "account_deleted"
  // Admin actions, recorded on the account that was changed or looked at.
  | "admin_role_changed"
  | "admin_sessions_revoked"
  | "admin_ai_limit_changed"
  // An admin opened one of the account's AI agents (persona, memory, reminders) or its chat.
  | "admin_viewed_agent"
  | "admin_viewed_agent_chat";

export type AuthMethod = "password" | "google";

export type Platform = "web" | "ios" | "android" | "unknown";

export type RequestOrigin = {
  country: string | null;
  city: string | null;
  platform: Platform;
  network: string | null;
};

/** Audit rows older than this are deleted by the scheduled handler. */
export const AUDIT_RETENTION_DAYS = 90;

const MAX_FIELD_LENGTH = 100;

function clean(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_FIELD_LENGTH) : null;
}

/**
 * Best guess at the client from its User-Agent. The native apps do not identify themselves, so
 * this relies on their HTTP stacks: okhttp/Dalvik on Android, CFNetwork/Darwin on iOS.
 */
export function detectPlatform(userAgent: string | null | undefined): Platform {
  if (!userAgent) {
    return "unknown";
  }
  // Browsers (including mobile browsers) all start with Mozilla/; they are the web client.
  if (userAgent.startsWith("Mozilla/")) {
    return "web";
  }
  if (/okhttp|Dalvik|Android/i.test(userAgent)) {
    return "android";
  }
  if (/CFNetwork|Darwin|iPhone|iPad|iOS/i.test(userAgent)) {
    return "ios";
  }
  return "unknown";
}

export function requestOrigin(request: Request): RequestOrigin {
  const cf = request.cf as Record<string, unknown> | undefined;
  return {
    country: clean(cf?.country),
    city: clean(cf?.city),
    platform: detectPlatform(request.headers.get("User-Agent")),
    network: clean(cf?.asOrganization),
  };
}

export async function recordAuditEvent(
  db: D1Database,
  input: {
    event: AuditEvent;
    userId: string | null;
    origin: RequestOrigin;
    method?: AuthMethod;
  }
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO audit_events (id, user_id, event, method, country, city, platform, network, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
      )
      .bind(
        crypto.randomUUID(),
        input.userId,
        input.event,
        input.method ?? null,
        input.origin.country,
        input.origin.city,
        input.origin.platform,
        input.origin.network,
        new Date().toISOString()
      )
      .run();
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "audit_write_failed",
        auditEvent: input.event,
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }
}

/** Deletes audit rows past the retention window. Returns how many were removed. */
export async function pruneAuditEvents(db: D1Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const result = await db
    .prepare("DELETE FROM audit_events WHERE created_at < ?1")
    .bind(cutoff.toISOString())
    .run();
  return result.meta.changes ?? 0;
}
