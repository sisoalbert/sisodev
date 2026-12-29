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

/** This month (UTC). Limits are in US cents, `spent` is in USD. */
export type AiUsage = { limitCents: number; isCustomLimit: boolean; defaultLimitCents: number; spent: number };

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
  /** Null for an AI agent's own account: its owner has the limit. */
  ai: AiUsage | null;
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
  agents: {
    userId: string;
    name: string;
    handle: string | null;
    color: string;
    createdAt: string;
    lastMessageAt: string | null;
    messages: number;
    scheduledReminders: number;
  }[];
};

// ---- AI agents (/api/v1/admin/agents, siso-backend/src/routes/admin-agents.ts) ----

export type AgentUsage = {
  runs: number;
  modelCalls: number;
  toolCalls: number;
  toolErrors: number;
  fallbacks: number;
  remindersPosted: number;
};

export type AgentStats = {
  agents: number;
  owners: number;
  withMemory: number;
  chats: number;
  messages: number;
  /** Agent chats whose last message was in the last 7 days. */
  activeChats7d: number;
  /** Day of the first traced run (YYYY-MM-DD), or null if nothing has been traced yet. */
  tracingSince: string | null;
  /** Chat reminders that exist (each was created by a create_reminder tool call). */
  remindersCreated: number;
  chatReminders: { status: string; count: number }[];
  last30d: AgentUsage;
  toolUsage30d: { tool: string; count: number }[];
  runsByDay: { day: string; count: number }[];
};

export type AdminAgent = {
  userId: string;
  name: string;
  handle: string | null;
  description: string;
  color: string;
  eyes: number;
  createdAt: string;
  memoryChars: number;
  owner: { id: string; email: string; username: string | null };
  conversationId: string | null;
  lastMessageAt: string | null;
  messages: number;
  scheduledReminders: number;
  runs30d: number;
  toolCalls30d: number;
  fallbacks30d: number;
};

export type AgentList = { agents: AdminAgent[]; total: number; limit: number; offset: number };

/** All-time numbers from the chat log and D1, including activity from before tracing. */
export type AgentHistory = {
  ownerMessages: number;
  agentReplies: number;
  reminderPosts: number;
  firstMessageAt: string | null;
  lastMessageAt: string | null;
  remindersCreated: number;
  remindersCreated30d: number;
  memoryFactsByAgent: number;
  messagesByDay: { day: string; owner: number; agent: number }[];
  tracedRuns: number;
  /** When this agent's first traced run happened; earlier runs have no trace. */
  tracingSince: string | null;
};

export type AgentDetail = {
  history: AgentHistory;
  agent: {
    userId: string;
    name: string;
    handle: string | null;
    description: string;
    instructions: string;
    memory: string;
    color: string;
    eyes: number;
    createdAt: string;
    updatedAt: string;
  };
  owner: { id: string; email: string; username: string | null; timezone: string | null };
  conversations: { id: string; createdAt: string; lastMessageAt: string | null; messages: number }[];
  reminders: {
    id: string;
    title: string;
    notes: string;
    remindAt: string;
    repeat: string;
    status: string;
    lastSentAt: string | null;
    timezone: string;
    createdAt: string;
  }[];
  last30d: AgentUsage;
  toolUsage30d: { tool: string; count: number }[];
  runsByDay: { day: string; count: number }[];
};

/** One step of an agent run (siso-backend/src/lib/agent-trace.ts AgentTraceStep). */
export type AgentTraceStep =
  | {
      kind: "model";
      model: string | null;
      ms: number;
      ok: boolean;
      error?: string;
      text?: string;
      toolCalls?: string[];
      tokens?: number;
      cost?: number;
    }
  | { kind: "tool"; name: string; args: unknown; ok: boolean; result: unknown; ms: number }
  | { kind: "transcription"; model: string; ms: number; ok: boolean; error?: string; cost?: number }
  | { kind: "reminder"; reminderId: string; title: string };

export type AgentRun = {
  id: string;
  trigger: "reply" | "reminder";
  startedAt: string;
  durationMs: number;
  answeredSeq: number | null;
  replySeq: number | null;
  outcome: "ok" | "fallback" | "rate_limited" | "limit_reached" | "not_configured" | "error";
  error: string | null;
  modelCalls: number;
  toolCalls: number;
  steps: AgentTraceStep[];
};

export type ThreadMessage = {
  id: string;
  seq: number;
  senderId: string;
  text: string;
  createdAt: string;
  /** Set on a voice message. */
  audio?: { duration: number; transcription: string | null };
};

export type AgentThread = {
  conversationId: string;
  agentUserId: string;
  ownerId: string;
  /** Newest first. */
  messages: ThreadMessage[];
  runs: AgentRun[];
  hasMore: boolean;
};

// ---- Model call costs (/api/v1/admin/costs, siso-backend/src/routes/admin-costs.ts) ----

/** Null tokens or cost: OpenRouter reported none, which is not the same as zero. */
export type CostGroup = {
  calls: number;
  failed: number;
  totalTokens: number | null;
  cost: number | null;
};

export type CostStats = {
  days: number;
  retentionDays: number;
  /** The oldest recorded call, or null when nothing has been recorded yet. */
  recordedSince: string | null;
  totals: {
    calls: number;
    failed: number;
    retries: number;
    /** Agent replies that called the model at least once. */
    replies: number;
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    cachedTokens: number | null;
    cacheWriteTokens: number | null;
    reasoningTokens: number | null;
    cost: number | null;
    callsWithTokens: number;
    callsWithCost: number;
    avgTokensPerReply: number | null;
    avgCostPerReply: number | null;
    avgDurationMs: number | null;
  };
  byDay: (CostGroup & { day: string })[];
  /** Most tokens first; `name` is null for a deleted agent. */
  byAgent: (CostGroup & { agentUserId: string; name: string | null; handle: string | null })[];
  /** Most tokens first; `model` is null for calls that never reached one. */
  byModel: (CostGroup & { model: string | null })[];
};

export type ModelCall = {
  id: string;
  createdAt: string;
  agent: { userId: string; name: string | null; handle: string | null };
  ownerId: string | null;
  conversationId: string | null;
  runId: string;
  callIndex: number;
  attempt: number;
  requestedModel: string;
  model: string | null;
  generationId: string | null;
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
  finishReason: string | null;
  durationMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  cachedTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  cost: number | null;
};

export type ModelCallPage = { calls: ModelCall[]; nextBefore: string | null };

// ---- Balance (/api/v1/admin/accounting, siso-backend/src/routes/admin-accounting.ts) ----

/** Amounts are in USD; the totals are all-time. */
export type Accounting = {
  /** Can be negative when more was spent than added. */
  balance: number;
  added: number;
  spent: number;
  /** Successful calls that reported no cost, so nothing was taken off for them. */
  callsWithoutCost: number;
  totalEntries: number;
  /** Newest first, at most 100. `amount` is negative for a correction. */
  entries: { id: string; createdAt: string; amount: number; note: string; addedBy: string | null }[];
};
