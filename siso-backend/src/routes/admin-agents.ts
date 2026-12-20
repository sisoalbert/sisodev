import { Hono } from "hono";
import { parseMemory } from "../lib/agent-memory.ts";
import { parseRunSteps } from "../lib/agent-trace.ts";
import { recordAuditEvent, requestOrigin } from "../lib/audit.ts";
import type { AppEnv } from "../types.ts";

/**
 * Admin API for AI agents (docs/admin.md), mounted at /api/v1/admin/agents behind requireAdmin.
 *
 * Unlike the rest of the admin API this returns user content: an agent's persona, memory,
 * reminders and its chat with its owner, with the trace of every model and tool call. It covers
 * agent chats only, never chats between people, and opening an agent or its chat is written to
 * the owner's audit log (`admin_viewed_agent`, `admin_viewed_agent_chat`).
 */

const DAY_MS = 86_400_000;
const ACTIVITY_DAYS = 30;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const MAX_QUERY_LENGTH = 100;
const THREAD_PAGE_SIZE = 40;

function parseIntParam(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

function likeContains(query: string): string {
  return `%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** First day (YYYY-MM-DD) of the activity window, inclusive. */
function windowStart(now: number): string {
  return new Date(now - (ACTIVITY_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
}

/** One entry per day of the window, zero when nothing happened. */
function fillDays(rows: { day: string; count: number }[], now: number) {
  const byDay = new Map(rows.map((row) => [row.day, row.count]));
  return Array.from({ length: ACTIVITY_DAYS }, (_, i) => {
    const day = new Date(now - (ACTIVITY_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    return { day, count: byDay.get(day) ?? 0 };
  });
}

type MetricRow = { metric: string; count: number };

/** Splits counter rows into named totals and per-tool counts. */
function summariseMetrics(rows: MetricRow[]) {
  const totals = { runs: 0, modelCalls: 0, toolCalls: 0, toolErrors: 0, fallbacks: 0, remindersPosted: 0 };
  const tools: { tool: string; count: number }[] = [];
  for (const row of rows) {
    switch (row.metric) {
      case "run":
        totals.runs = row.count;
        break;
      case "model_call":
        totals.modelCalls = row.count;
        break;
      case "tool_call":
        totals.toolCalls = row.count;
        break;
      case "tool_error":
        totals.toolErrors = row.count;
        break;
      case "fallback":
        totals.fallbacks = row.count;
        break;
      case "reminder_posted":
        totals.remindersPosted = row.count;
        break;
      default:
        if (row.metric.startsWith("tool:")) {
          tools.push({ tool: row.metric.slice(5), count: row.count });
        }
    }
  }
  tools.sort((a, b) => b.count - a.count);
  return { totals, tools };
}

/** Conversations an agent takes part in (as either participant). */
const AGENT_CONVERSATION = "(c.user_a_id = a.user_id OR c.user_b_id = a.user_id)";

export const adminAgentsRoutes = new Hono<AppEnv>();

/** Totals and 30-day usage across all agents, for the Agents tab. */
adminAgentsRoutes.get("/stats", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const since = windowStart(now);

  const [agents, chats, reminders, metrics, runsByDay, tracing, chatsByDay] = await db.batch([
    db.prepare(
      `SELECT COUNT(*) AS agents, COUNT(DISTINCT owner_id) AS owners,
              COALESCE(SUM(memory_md <> ''), 0) AS with_memory
         FROM agents`
    ),
    db.prepare(
      `SELECT COUNT(*) AS chats, COALESCE(SUM(c.last_message_seq), 0) AS messages
         FROM conversations c
        WHERE EXISTS (SELECT 1 FROM agents a WHERE ${AGENT_CONVERSATION})`
    ),
    db.prepare("SELECT status, COUNT(*) AS count FROM reminders WHERE delivery = 'chat' GROUP BY status"),
    db
      .prepare(
        "SELECT metric, SUM(count) AS count FROM agent_activity_daily WHERE day >= ?1 GROUP BY metric"
      )
      .bind(since),
    db
      .prepare(
        `SELECT day, SUM(count) AS count FROM agent_activity_daily
          WHERE day >= ?1 AND metric = 'run' GROUP BY day`
      )
      .bind(since),
    // The first day any run was traced: usage counters only cover activity from then on.
    db.prepare("SELECT MIN(day) AS first_day FROM agent_activity_daily"),
    // Agent chats with activity per day (from D1, so it includes untraced history).
    db
      .prepare(
        `SELECT substr(c.last_message_at, 1, 10) AS day, COUNT(*) AS count
           FROM conversations c
          WHERE c.last_message_at >= ?1 AND EXISTS (SELECT 1 FROM agents a WHERE ${AGENT_CONVERSATION})
          GROUP BY day`
      )
      .bind(`${since}T00:00:00.000Z`),
  ]);

  const a = agents.results[0] as { agents: number; owners: number; with_memory: number };
  const ch = chats.results[0] as { chats: number; messages: number };
  const { totals, tools } = summariseMetrics(metrics.results as MetricRow[]);
  const activeChats7d = (chatsByDay.results as { day: string; count: number }[])
    .filter((r) => r.day >= new Date(now - 6 * DAY_MS).toISOString().slice(0, 10))
    .reduce((sum, r) => sum + r.count, 0);
  return c.json(
    {
      agents: a.agents,
      owners: a.owners,
      withMemory: a.with_memory,
      chats: ch.chats,
      messages: ch.messages,
      /** Agent chats whose last message was in the last 7 days. */
      activeChats7d,
      /** Day (YYYY-MM-DD) of the first traced run, or null when nothing has been traced yet. */
      tracingSince: (tracing.results[0] as { first_day: string | null } | undefined)?.first_day ?? null,
      remindersCreated: (reminders.results as { count: number }[]).reduce((sum, r) => sum + r.count, 0),
      chatReminders: reminders.results as { status: string; count: number }[],
      last30d: totals,
      toolUsage30d: tools,
      runsByDay: fillDays(runsByDay.results as { day: string; count: number }[], now),
    },
    200
  );
});

type AgentListRow = {
  user_id: string;
  name: string;
  handle: string | null;
  description: string;
  color: string;
  eyes: number;
  created_at: string;
  memory_chars: number;
  owner_id: string;
  owner_email: string;
  owner_username: string | null;
  conversation_id: string | null;
  last_message_at: string | null;
  messages: number;
  scheduled_reminders: number;
  runs_30d: number;
  tool_calls_30d: number;
  fallbacks_30d: number;
};

/** Paged agent list; `q` matches the agent's name or @handle, or the owner's email. */
adminAgentsRoutes.get("/", async (c) => {
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, MAX_QUERY_LENGTH);
  const limit = parseIntParam(c.req.query("limit"), DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const offset = parseIntParam(c.req.query("offset"), 0, 0, 1_000_000);
  const since = windowStart(Date.now());

  const params: unknown[] = [since];
  let whereSql = "";
  if (q) {
    params.push(likeContains(q));
    whereSql = `WHERE (lower(a.name) LIKE ?2 ESCAPE '\\' OR u.username LIKE ?2 ESCAPE '\\' OR o.email LIKE ?2 ESCAPE '\\')`;
  }
  const sum = (metric: string) =>
    `(SELECT COALESCE(SUM(d.count), 0) FROM agent_activity_daily d
       WHERE d.agent_user_id = a.user_id AND d.day >= ?1 AND d.metric = '${metric}')`;

  const [list, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT a.user_id, a.name, u.username AS handle, a.description, a.color, a.eyes, a.created_at,
              length(a.memory_md) AS memory_chars,
              o.id AS owner_id, o.email AS owner_email, o.username AS owner_username,
              (SELECT c.id FROM conversations c WHERE ${AGENT_CONVERSATION}
                ORDER BY c.last_message_at DESC LIMIT 1) AS conversation_id,
              (SELECT MAX(c.last_message_at) FROM conversations c WHERE ${AGENT_CONVERSATION}) AS last_message_at,
              (SELECT COALESCE(SUM(c.last_message_seq), 0) FROM conversations c WHERE ${AGENT_CONVERSATION}) AS messages,
              (SELECT COUNT(*) FROM reminders r
                WHERE r.agent_user_id = a.user_id AND r.status = 'scheduled') AS scheduled_reminders,
              ${sum("run")} AS runs_30d,
              ${sum("tool_call")} AS tool_calls_30d,
              ${sum("fallback")} AS fallbacks_30d
         FROM agents a
         JOIN users u ON u.id = a.user_id
         JOIN users o ON o.id = a.owner_id
         ${whereSql}
        ORDER BY last_message_at IS NULL, last_message_at DESC, a.created_at DESC
        LIMIT ${limit} OFFSET ${offset}`
    ).bind(...params),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM agents a
         JOIN users u ON u.id = a.user_id JOIN users o ON o.id = a.owner_id
         ${whereSql.replaceAll("?2", "?1")}`
    ).bind(...params.slice(1)),
  ]);

  return c.json(
    {
      agents: (list.results as AgentListRow[]).map((row) => ({
        userId: row.user_id,
        name: row.name,
        handle: row.handle,
        description: row.description,
        color: row.color,
        eyes: row.eyes,
        createdAt: row.created_at,
        memoryChars: row.memory_chars,
        owner: { id: row.owner_id, email: row.owner_email, username: row.owner_username },
        conversationId: row.conversation_id,
        lastMessageAt: row.last_message_at,
        messages: row.messages,
        scheduledReminders: row.scheduled_reminders,
        runs30d: row.runs_30d,
        toolCalls30d: row.tool_calls_30d,
        fallbacks30d: row.fallbacks_30d,
      })),
      total: (total.results[0] as { total: number }).total,
      limit,
      offset,
    },
    200
  );
});

type AgentDetailRow = {
  user_id: string;
  name: string;
  handle: string | null;
  description: string;
  instructions: string;
  memory_md: string;
  color: string;
  eyes: number;
  created_at: string;
  updated_at: string;
  owner_id: string;
  owner_email: string;
  owner_username: string | null;
  owner_timezone: string | null;
};

/** One agent: persona, memory, reminders, chats and 30-day activity. Audited on the owner. */
adminAgentsRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const now = Date.now();
  const since = windowStart(now);

  const [agentResult, conversations, reminders, metrics, runsByDay] = await db.batch([
    db
      .prepare(
        `SELECT a.user_id, a.name, u.username AS handle, a.description, a.instructions, a.memory_md,
                a.color, a.eyes, a.created_at, a.updated_at,
                o.id AS owner_id, o.email AS owner_email, o.username AS owner_username,
                o.timezone AS owner_timezone
           FROM agents a JOIN users u ON u.id = a.user_id JOIN users o ON o.id = a.owner_id
          WHERE a.user_id = ?1`
      )
      .bind(id),
    db
      .prepare(
        `SELECT c.id, c.created_at, c.last_message_at, c.last_message_seq
           FROM conversations c, agents a
          WHERE a.user_id = ?1 AND ${AGENT_CONVERSATION}
          ORDER BY c.last_message_at DESC`
      )
      .bind(id),
    db
      .prepare(
        `SELECT id, title, notes, remind_at, repeat, status, last_sent_at, timezone, created_at
           FROM reminders WHERE agent_user_id = ?1
          ORDER BY status = 'scheduled' DESC, remind_at DESC LIMIT 50`
      )
      .bind(id),
    db
      .prepare(
        `SELECT metric, SUM(count) AS count FROM agent_activity_daily
          WHERE agent_user_id = ?1 AND day >= ?2 GROUP BY metric`
      )
      .bind(id, since),
    db
      .prepare(
        `SELECT day, SUM(count) AS count FROM agent_activity_daily
          WHERE agent_user_id = ?1 AND day >= ?2 AND metric = 'run' GROUP BY day`
      )
      .bind(id, since),
  ]);

  const row = agentResult.results[0] as AgentDetailRow | undefined;
  if (!row) {
    return c.json({ error: "Agent not found" }, 404);
  }

  await recordAuditEvent(db, {
    event: "admin_viewed_agent",
    userId: row.owner_id,
    origin: requestOrigin(c.req.raw),
  });

  type ReminderRow = {
    id: string;
    title: string;
    notes: string;
    remind_at: string;
    repeat: string;
    status: string;
    last_sent_at: string | null;
    timezone: string;
    created_at: string;
  };
  const { totals, tools } = summariseMetrics(metrics.results as MetricRow[]);

  // All-time numbers from the data itself, so the page is complete for activity from before run
  // tracing existed: each chat's message log, plus what the agent's tools left in D1.
  const conversationRows = conversations.results as { id: string }[];
  const summaries = await Promise.all(
    conversationRows.map((conv) =>
      c.env.CHAT_ROOMS.getByName(conv.id).getAgentSummary({ agentUserId: id, sinceDay: since })
    )
  );
  const created = await db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(created_at >= ?2), 0) AS last_30d
         FROM reminders WHERE agent_user_id = ?1`
    )
    .bind(id, `${since}T00:00:00.000Z`)
    .first<{ total: number; last_30d: number }>();
  const dayTotals = new Map<string, { owner: number; agent: number }>();
  for (const summary of summaries) {
    for (const d of summary.byDay) {
      const entry = dayTotals.get(d.day) ?? { owner: 0, agent: 0 };
      entry.owner += d.owner;
      entry.agent += d.agent;
      dayTotals.set(d.day, entry);
    }
  }
  const earliest = (values: (string | null)[]) =>
    values.filter((v): v is string => v !== null).sort()[0] ?? null;
  const latest = (values: (string | null)[]) =>
    values.filter((v): v is string => v !== null).sort().at(-1) ?? null;
  const ownerMessages = summaries.reduce((sum, s) => sum + s.ownerMessages, 0);
  const agentMessages = summaries.reduce((sum, s) => sum + s.agentMessages, 0);
  const reminderPosts = summaries.reduce((sum, s) => sum + s.reminderPosts, 0);
  const history = {
    ownerMessages,
    agentReplies: agentMessages - reminderPosts,
    reminderPosts,
    firstMessageAt: earliest(summaries.map((s) => s.firstMessageAt)),
    lastMessageAt: latest(summaries.map((s) => s.lastMessageAt)),
    /** Reminders the agent created with create_reminder that still exist (cancelled ones are deleted). */
    remindersCreated: created?.total ?? 0,
    remindersCreated30d: created?.last_30d ?? 0,
    /** Facts the agent saved with add_memory (dated bullets); other lines were written by the owner. */
    memoryFactsByAgent: parseMemory(row.memory_md).length,
    messagesByDay: fillDays([], now).map(({ day }) => ({
      day,
      owner: dayTotals.get(day)?.owner ?? 0,
      agent: dayTotals.get(day)?.agent ?? 0,
    })),
    tracedRuns: summaries.reduce((sum, s) => sum + s.tracedRuns, 0),
    /** When the first traced run of this agent happened; earlier runs have no trace. */
    tracingSince: earliest(summaries.map((s) => s.firstTracedAt)),
  };

  return c.json(
    {
      history,
      agent: {
        userId: row.user_id,
        name: row.name,
        handle: row.handle,
        description: row.description,
        instructions: row.instructions,
        memory: row.memory_md,
        color: row.color,
        eyes: row.eyes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      owner: {
        id: row.owner_id,
        email: row.owner_email,
        username: row.owner_username,
        timezone: row.owner_timezone,
      },
      conversations: (
        conversations.results as {
          id: string;
          created_at: string;
          last_message_at: string | null;
          last_message_seq: number;
        }[]
      ).map((conv) => ({
        id: conv.id,
        createdAt: conv.created_at,
        lastMessageAt: conv.last_message_at,
        messages: conv.last_message_seq,
      })),
      reminders: (reminders.results as ReminderRow[]).map((r) => ({
        id: r.id,
        title: r.title,
        notes: r.notes,
        remindAt: r.remind_at,
        repeat: r.repeat,
        status: r.status,
        lastSentAt: r.last_sent_at,
        timezone: r.timezone,
        createdAt: r.created_at,
      })),
      last30d: totals,
      toolUsage30d: tools,
      runsByDay: fillDays(runsByDay.results as { day: string; count: number }[], now),
    },
    200
  );
});

/**
 * A page of an agent's chat with its owner, newest first, with the traces of the runs behind the
 * agent's messages. `before` is the oldest seq already shown. The first page is audited.
 */
adminAgentsRoutes.get("/:id/conversations/:conversationId", async (c) => {
  const id = c.req.param("id");
  const conversationId = c.req.param("conversationId");
  const conversation = await c.env.DB.prepare(
    `SELECT c.id, a.owner_id FROM conversations c JOIN agents a ON a.user_id = ?1
      WHERE c.id = ?2 AND ${AGENT_CONVERSATION}`
  )
    .bind(id, conversationId)
    .first<{ id: string; owner_id: string }>();
  if (!conversation) {
    return c.json({ error: "Conversation not found" }, 404);
  }

  const beforeRaw = c.req.query("before");
  const beforeSeq = beforeRaw === undefined ? undefined : parseIntParam(beforeRaw, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntParam(c.req.query("limit"), THREAD_PAGE_SIZE, 1, 100);
  const thread = await c.env.CHAT_ROOMS.getByName(conversation.id).getAgentThread({ beforeSeq, limit });

  if (beforeSeq === undefined) {
    await recordAuditEvent(c.env.DB, {
      event: "admin_viewed_agent_chat",
      userId: conversation.owner_id,
      origin: requestOrigin(c.req.raw),
    });
  }

  return c.json(
    {
      conversationId: conversation.id,
      agentUserId: id,
      ownerId: conversation.owner_id,
      messages: thread.messages,
      runs: thread.runs.map(({ stepsJson, ...run }) => ({ ...run, steps: parseRunSteps(stepsJson) })),
      hasMore: thread.hasMore,
    },
    200
  );
});
