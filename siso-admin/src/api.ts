export const API_URL = (
  import.meta.env.VITE_API_URL || "https://siso-backend.sisodev-com.workers.dev"
).replace(/\/+$/, "");

/**
 * The session token lives in sessionStorage, not localStorage: an admin session ends when the
 * tab closes, and other tabs or later visits never pick it up.
 */
const TOKEN_KEY = "siso_admin_token";

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Fires when the API says the session is gone, so the app returns to sign-in. */
export const sessionExpired = new EventTarget();

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/v1${path}`, {
      ...init,
      headers: {
        "X-Auth-Mode": "bearer",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new ApiError(0, `Can't reach the API at ${API_URL}`);
  }
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) {
    if (res.status === 401 && token) {
      setToken(null);
      sessionExpired.dispatchEvent(new Event("expired"));
    }
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

// ---- Types returned by /api/v1/admin (siso-backend/src/routes/admin.ts) ----

export type Role = "user" | "admin";

export type AdminUser = {
  id: string;
  email: string;
  username: string | null;
  role: Role;
  avatarUrl: string | null;
  emailVerified: boolean;
  hasPassword: boolean;
  googleLinked: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  noteCount: number;
  signup: {
    country: string | null;
    city: string | null;
    platform: string | null;
    network: string | null;
  };
};

export type Me = { id: string; email: string; username: string | null; role: Role };

export type Stats = {
  generatedAt: string;
  users: {
    total: number;
    admins: number;
    verified: number;
    new24h: number;
    new7d: number;
    new30d: number;
  };
  activeUsers: { day: number; week: number; month: number };
  activeSessions: number;
  content: {
    notes: number;
    photos: number;
    photoBytes: number;
    conversations: number;
    activeConversations: number;
    messages: number;
    avatars: number;
  };
  reminders: { status: string; count: number }[];
  notifications: { type: string; count: number; unread: number }[];
  pushDevices: { platform: string; count: number }[];
  signupsByDay: { day: string; count: number }[];
  signupsByPlatform: { platform: string; count: number }[];
  signupsByCountry: { country: string; count: number }[];
  auditLast7d: { event: string; count: number }[];
};

export type UserList = { users: AdminUser[]; total: number; limit: number; offset: number };

export type AuditEvent = {
  id: string;
  userId: string | null;
  email: string | null;
  event: string;
  method: string | null;
  country: string | null;
  city: string | null;
  platform: string | null;
  network: string | null;
  createdAt: string;
};

export type UserDetail = {
  user: AdminUser;
  counts: {
    notes: number;
    photos: number;
    photoBytes: number;
    conversations: number;
    reminders: number;
    notifications: number;
  };
  sessions: {
    id: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    platform: string;
    userAgent: string | null;
    current: boolean;
  }[];
  pushDevices: { id: string; kind: string; platform: string; createdAt: string; updatedAt: string }[];
  events: AuditEvent[];
};
