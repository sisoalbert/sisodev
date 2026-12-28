import { detectPlatform, type Platform } from "./audit.ts";

/**
 * Connections: the devices an account is signed in on (Profile → Connections). Each one is a
 * session, joined with the push device it registered, if any. Push tokens, session tokens and IP
 * addresses are never returned.
 */
export type Connection = {
  id: string;
  /** Device model, or the browser and system (e.g. "Chrome on macOS"). */
  name: string;
  platform: Platform;
  /** The session this request was made with. */
  current: boolean;
  /** Whether this device is registered for push notifications. */
  pushEnabled: boolean;
  createdAt: string;
  /** Touched at most hourly (lib/sessions.ts), so it is approximate. */
  lastSeenAt: string;
};

type ConnectionRow = {
  id: string;
  created_at: string;
  last_seen_at: string;
  user_agent: string | null;
  device_name: string | null;
  push_platform: Platform | null;
};

const MAX_CONNECTIONS = 100;
const MAX_DEVICE_NAME_LENGTH = 80;

/** The device model from the native apps' `X-Device-Name` header (URI-encoded), or null. */
export function deviceNameFrom(request: Request): string | null {
  const raw = request.headers.get("X-Device-Name");
  if (!raw) {
    return null;
  }
  try {
    const name = decodeURIComponent(raw)
      .replace(/\p{C}/gu, "")
      .trim()
      .slice(0, MAX_DEVICE_NAME_LENGTH);
    return name || null;
  } catch {
    return null;
  }
}

/** "Chrome on macOS" from a browser's User-Agent. Order matters: most browsers also say Chrome. */
function browserName(userAgent: string): string {
  const browser = /Edg(e|A|iOS)?\//.test(userAgent)
    ? "Edge"
    : /OPR\/|Opera/.test(userAgent)
      ? "Opera"
      : /SamsungBrowser\//.test(userAgent)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(userAgent)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(userAgent)
            ? "Chrome"
            : /Safari\//.test(userAgent)
              ? "Safari"
              : "Browser";
  const system = /iPhone/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : /Windows/.test(userAgent)
          ? "Windows"
          : /Macintosh|Mac OS X/.test(userAgent)
            ? "macOS"
            : /CrOS/.test(userAgent)
              ? "ChromeOS"
              : /Linux/.test(userAgent)
                ? "Linux"
                : null;
  return system ? `${browser} on ${system}` : browser;
}

function connectionName(row: ConnectionRow, platform: Platform): string {
  if (row.device_name) {
    return row.device_name;
  }
  switch (platform) {
    case "web":
      return row.user_agent ? browserName(row.user_agent) : "Web browser";
    case "ios":
      return "iPhone or iPad";
    case "android":
      return "Android device";
    case "unknown":
      return "Unknown device";
  }
}

/** The account's signed-in devices: this one first, then the most recently used. */
export async function listConnections(
  db: D1Database,
  userId: string,
  currentSessionId: string
): Promise<Connection[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.created_at, s.last_seen_at, s.user_agent, s.device_name,
              (SELECT d.platform FROM push_devices d
                WHERE d.session_id = s.id
                ORDER BY d.updated_at DESC LIMIT 1) AS push_platform
         FROM sessions s
        WHERE s.user_id = ?1 AND s.expires_at > ?2
        ORDER BY (s.id = ?3) DESC, s.last_seen_at DESC
        LIMIT ?4`
    )
    .bind(userId, new Date().toISOString(), currentSessionId, MAX_CONNECTIONS)
    .all<ConnectionRow>();

  return results.map((row) => {
    const platform = row.push_platform ?? detectPlatform(row.user_agent);
    return {
      id: row.id,
      name: connectionName(row, platform),
      platform,
      current: row.id === currentSessionId,
      pushEnabled: row.push_platform !== null,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    };
  });
}

/** Signs one device out; its push registration goes with the session (FK cascade). */
export async function revokeConnection(
  db: D1Database,
  userId: string,
  sessionId: string
): Promise<boolean> {
  const row = await db
    .prepare("DELETE FROM sessions WHERE id = ?1 AND user_id = ?2 RETURNING id")
    .bind(sessionId, userId)
    .first<{ id: string }>();
  return row !== null;
}

/** Names a session that has no device name yet, or a different one. Writes only on a change. */
export async function rememberDeviceName(
  db: D1Database,
  sessionId: string,
  deviceName: string | null
): Promise<void> {
  if (!deviceName) {
    return;
  }
  await db
    .prepare("UPDATE sessions SET device_name = ?2 WHERE id = ?1 AND device_name IS NOT ?2")
    .bind(sessionId, deviceName)
    .run();
}
