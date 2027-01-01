import { Hono } from "hono";
import {
  addAgentMcpServer,
  deleteAgentMcpServer,
  listAgentMcpServers,
  loadMcpToolLabels,
  MAX_ENABLED_MCP_TOOLS,
  MAX_MCP_SERVERS_PER_AGENT,
  mcpKey,
  refreshAgentMcpServer,
  updateAgentMcpServer,
  validateMcpServerInput,
} from "../lib/agent-mcp.ts";
import { loadAgentMemory, MAX_MEMORY_LENGTH, validateMemoryInput } from "../lib/agent-memory.ts";
import {
  AGENT_MODEL_TIERS,
  AGENT_MODELS,
  DEFAULT_AGENT_MODEL,
  resolveAgentModel,
} from "../lib/agent-models.ts";
import { AGENT_TOOLS, MAX_MODEL_CALLS, MAX_MODEL_CALLS_WITH_MCP } from "../lib/agent-tools.ts";
import { aiLimitResetDay, loadAiUsage } from "../lib/ai-limits.ts";
import {
  ACTIVITY_DAYS,
  type MetricRow,
  parseRunSteps,
  type StoredAgentRun,
  summariseMetrics,
  windowStart,
} from "../lib/agent-trace.ts";
import {
  AGENT_HISTORY_LIMIT,
  AGENT_SELECT_COLUMNS,
  type AgentRow,
  agentEmail,
  deleteAgents,
  listAgentsForOwner,
  MAX_AGENTS_PER_USER,
  toAgent,
} from "../lib/agents.ts";
import { AGENT_PASSWORD_HASH } from "../lib/crypto.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import { DEFAULT_TIME_ZONE, isValidTimeZone } from "../lib/timezones.ts";
import { isUniqueConstraintError } from "../lib/usernames.ts";
import {
  MAX_AGENT_BODY_BYTES,
  readBoundedJson,
  validateAgentInput,
  validateAgentModel,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

async function ownsAgent(db: D1Database, ownerId: string, agentUserId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 FROM agents WHERE user_id = ?1 AND owner_id = ?2")
    .bind(agentUserId, ownerId)
    .first();
  return row !== null;
}

/** Counts one attempt to reach an MCP server; the seconds to wait when there were too many. */
async function mcpRetryAfter(db: D1Database, userId: string): Promise<number | null> {
  const { limit, windowSeconds } = RATE_LIMITS.connectMcpUser;
  const rate = await new D1RateLimiter(db).consume(`connect-mcp:user:${userId}`, limit, windowSeconds);
  return rate.allowed ? null : rate.retryAfterSeconds;
}

/** Agent runs listed on the details page. */
const RECENT_RUNS = 10;

/** What the owner sees of a run: what happened, not the raw errors or tool payloads. */
function toRunSummary({ stepsJson, ...run }: StoredAgentRun, labels: Map<string, string>) {
  const steps = parseRunSteps(stepsJson);
  return {
    id: run.id,
    trigger: run.trigger,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    outcome: run.outcome,
    modelCalls: run.modelCalls,
    /** The model that wrote the reply. */
    model: steps.reduce<string | null>(
      (last, step) => (step.kind === "model" && step.model ? step.model : last),
      null
    ),
    tools: steps.flatMap((step) =>
      step.kind === "tool" ? [{ name: step.name, ok: step.ok, label: labels.get(step.name) }] : []
    ),
  };
}

export const agentsRoutes = new Hono<AppEnv>();

agentsRoutes.use("*", noStoreMiddleware);
agentsRoutes.use("*", requireAuth);

agentsRoutes.get("/", async (c) => {
  const agents = await listAgentsForOwner(c.env.DB, c.get("user").id);
  return c.json({ agents }, 200);
});

/**
 * Creates an agent: a bot account (`users.is_agent = 1`) plus its persona. The client then opens
 * a normal direct chat with `agent.userId`.
 */
agentsRoutes.post("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw, MAX_AGENT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const validated = validateAgentInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const owned = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM agents WHERE owner_id = ?1")
    .bind(user.id)
    .first<{ count: number }>();
  if ((owned?.count ?? 0) >= MAX_AGENTS_PER_USER) {
    return c.json({ error: `You can have up to ${MAX_AGENTS_PER_USER} agents` }, 409);
  }

  const limiter = new D1RateLimiter(c.env.DB);
  const rate = await limiter.consume(
    `create-agent:user:${user.id}`,
    RATE_LIMITS.createAgentUser.limit,
    RATE_LIMITS.createAgentUser.windowSeconds
  );
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    return c.json({ error: "Too many agents created. Please try again later." }, 429);
  }

  const agentUserId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, email_verified, username, is_agent, created_at, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4, 1, ?5, ?5)`
      ).bind(agentUserId, agentEmail(agentUserId), AGENT_PASSWORD_HASH, validated.handle, nowIso),
      c.env.DB.prepare(
        `INSERT INTO agents (user_id, owner_id, name, description, instructions, color, eyes, model, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`
      ).bind(
        agentUserId,
        user.id,
        validated.name,
        validated.description,
        validated.instructions,
        validated.color,
        validated.eyes,
        validated.model,
        nowIso
      ),
    ]);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json({ error: "That username is already taken" }, 409);
    }
    throw error;
  }

  const row = await c.env.DB.prepare(
    `SELECT ${AGENT_SELECT_COLUMNS}
     FROM agents a INNER JOIN users u ON u.id = a.user_id
     WHERE a.user_id = ?1`
  )
    .bind(agentUserId)
    .first<AgentRow>();
  if (!row) {
    return c.json({ error: "Could not create the agent" }, 500);
  }
  return c.json({ agent: toAgent(row) }, 201);
});

/** The AI models an agent can use and the sections to show them in, both in display order. Registered before `/:id`. */
agentsRoutes.get("/models", (c) =>
  c.json({ tiers: AGENT_MODEL_TIERS, models: AGENT_MODELS, defaultModel: DEFAULT_AGENT_MODEL }, 200)
);

/** The monthly limit the user's agents share and what they have spent of it. Before `/:id`. */
agentsRoutes.get("/quota", async (c) => {
  const now = new Date();
  const usage = await loadAiUsage(c.env.DB, c.get("user").id, now);
  if (!usage) {
    return c.json({ error: "User not found" }, 404);
  }
  return c.json(
    { limitCents: usage.limitCents, spent: usage.spent, resetsOn: aiLimitResetDay(now) },
    200
  );
});

/**
 * Everything the owner can see about one of their agents: persona, memory, the environment it runs
 * in, its tools with 30-day usage, and its latest runs. The runs come from the owner's own chat.
 */
agentsRoutes.get("/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const db = c.env.DB;

  const row = await db
    .prepare(
      `SELECT ${AGENT_SELECT_COLUMNS}, a.instructions, a.memory_md
         FROM agents a INNER JOIN users u ON u.id = a.user_id
        WHERE a.user_id = ?1 AND a.owner_id = ?2`
    )
    .bind(id, user.id)
    .first<AgentRow & { instructions: string; memory_md: string }>();
  if (!row) {
    return c.json({ error: "Agent not found" }, 404);
  }

  const [metrics, conversations, reminders, owner, notes] = await db.batch([
    db
      .prepare(
        `SELECT metric, SUM(count) AS count FROM agent_activity_daily
          WHERE agent_user_id = ?1 AND day >= ?2 GROUP BY metric`
      )
      .bind(id, windowStart(Date.now())),
    db
      .prepare(
        `SELECT id FROM conversations
          WHERE (user_a_id = ?1 AND user_b_id = ?2) OR (user_a_id = ?2 AND user_b_id = ?1)`
      )
      .bind(id, user.id),
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM reminders WHERE agent_user_id = ?1 AND status = 'scheduled'"
      )
      .bind(id),
    db.prepare("SELECT timezone FROM users WHERE id = ?1").bind(user.id),
    db.prepare("SELECT COUNT(*) AS count FROM agent_notes WHERE agent_user_id = ?1").bind(id),
  ]);

  const mcpServers = (await listAgentMcpServers(db, user.id, id)).map((server) => ({
    id: server.id,
    name: server.name,
    enabled: server.enabled,
    enabledTools: server.tools.filter((tool) => tool.enabled).length,
  }));
  const toolLabels = await loadMcpToolLabels(db, id);
  const hasMcpTools = mcpServers.some((server) => server.enabled && server.enabledTools > 0);

  const conversation = conversations.results[0] as { id: string } | undefined;
  const runs = conversation
    ? await c.env.CHAT_ROOMS.getByName(conversation.id).getRecentAgentRuns(RECENT_RUNS)
    : [];
  const { totals, tools } = summariseMetrics(metrics.results as MetricRow[]);
  const toolCounts = new Map(tools.map((item) => [item.tool, item.count]));
  const timezone = (owner.results[0] as { timezone: string | null } | undefined)?.timezone ?? null;

  return c.json(
    {
      agent: { ...toAgent(row), instructions: row.instructions, memory: row.memory_md },
      environment: {
        provider: "OpenRouter",
        model: resolveAgentModel(row.model).id,
        modelName: resolveAgentModel(row.model).name,
        contextWindow: resolveAgentModel(row.model).contextWindow,
        ready: Boolean(c.env.OPENROUTER_API_KEY),
        timeZone: isValidTimeZone(timezone) ? timezone : DEFAULT_TIME_ZONE,
        historyMessages: AGENT_HISTORY_LIMIT,
        maxModelCalls: hasMcpTools ? MAX_MODEL_CALLS_WITH_MCP : MAX_MODEL_CALLS,
        maxMemoryLength: MAX_MEMORY_LENGTH,
      },
      capabilities: AGENT_TOOLS.map(({ function: { name } }) => ({
        name,
        uses: toolCounts.get(name) ?? 0,
      })),
      mcpServers,
      usage: { days: ACTIVITY_DAYS, ...totals },
      scheduledReminders: (reminders.results[0] as { count: number }).count,
      noteCount: (notes.results[0] as { count: number }).count,
      runs: runs.map((run) => toRunSummary(run, toolLabels)),
    },
    200
  );
});

/** The agent's memory note, for the owner to read in the app. */
agentsRoutes.get("/:id/memory", async (c) => {
  const memory = await loadAgentMemory(c.env.DB, c.get("user").id, c.req.param("id"));
  if (memory === null) {
    return c.json({ error: "Agent not found" }, 404);
  }
  return c.json({ memory, maxLength: MAX_MEMORY_LENGTH }, 200);
});

/** Replaces the agent's memory note with the owner's edited text (empty clears it). */
agentsRoutes.put("/:id/memory", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const parsed = await readBoundedJson(c.req.raw, MAX_AGENT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const validated = validateMemoryInput((parsed.data as { memory?: unknown } | null)?.memory);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }
  const row = await c.env.DB.prepare(
    `UPDATE agents SET memory_md = ?3, updated_at = ?4
      WHERE user_id = ?1 AND owner_id = ?2
      RETURNING memory_md`
  )
    .bind(c.req.param("id"), user.id, validated.memory, new Date().toISOString())
    .first<{ memory_md: string }>();
  if (!row) {
    return c.json({ error: "Agent not found" }, 404);
  }
  return c.json({ memory: row.memory_md, maxLength: MAX_MEMORY_LENGTH }, 200);
});

/** Changes the AI model; the agent uses it from its next reply. */
agentsRoutes.put("/:id/model", requireCsrfForCookieAuth, async (c) => {
  const parsed = await readBoundedJson(c.req.raw, MAX_AGENT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const validated = validateAgentModel((parsed.data as { model?: unknown } | null)?.model);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }
  const row = await c.env.DB.prepare(
    `UPDATE agents SET model = ?3, updated_at = ?4
      WHERE user_id = ?1 AND owner_id = ?2
      RETURNING model`
  )
    .bind(c.req.param("id"), c.get("user").id, validated.model, new Date().toISOString())
    .first<{ model: string }>();
  if (!row) {
    return c.json({ error: "Agent not found" }, 404);
  }
  return c.json({ model: row.model }, 200);
});

/** MCP servers linked to this agent only (docs/agents.md, "Connected tools (MCP)"). */
agentsRoutes.get("/:id/mcp", async (c) => {
  const userId = c.get("user").id;
  if (!(await ownsAgent(c.env.DB, userId, c.req.param("id")))) {
    return c.json({ error: "Agent not found" }, 404);
  }
  return c.json(
    {
      servers: await listAgentMcpServers(c.env.DB, userId, c.req.param("id")),
      maxServers: MAX_MCP_SERVERS_PER_AGENT,
      maxEnabledTools: MAX_ENABLED_MCP_TOOLS,
    },
    200
  );
});

agentsRoutes.post("/:id/mcp", requireCsrfForCookieAuth, async (c) => {
  const userId = c.get("user").id;
  const agentId = c.req.param("id");
  const parsed = await readBoundedJson(c.req.raw, MAX_AGENT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const input = validateMcpServerInput(parsed.data);
  if (!input.ok) {
    return c.json({ error: input.error }, 400);
  }
  if (!(await ownsAgent(c.env.DB, userId, agentId))) {
    return c.json({ error: "Agent not found" }, 404);
  }
  const retryAfter = await mcpRetryAfter(c.env.DB, userId);
  if (retryAfter !== null) {
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "Too many connection attempts. Please try again later." }, 429);
  }
  const result = await addAgentMcpServer(c.env.DB, mcpKey(c.env), userId, agentId, input);
  return result.ok
    ? c.json({ server: result.server, skippedTools: result.skippedTools }, 201)
    : c.json({ error: result.error }, result.status);
});

agentsRoutes.patch("/:id/mcp/:serverId", requireCsrfForCookieAuth, async (c) => {
  const parsed = await readBoundedJson(c.req.raw, MAX_AGENT_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const result = await updateAgentMcpServer(
    c.env.DB,
    c.get("user").id,
    c.req.param("id"),
    c.req.param("serverId"),
    parsed.data
  );
  return result.ok
    ? c.json({ server: result.server }, 200)
    : c.json({ error: result.error }, result.status);
});

agentsRoutes.post("/:id/mcp/:serverId/refresh", requireCsrfForCookieAuth, async (c) => {
  const userId = c.get("user").id;
  const retryAfter = await mcpRetryAfter(c.env.DB, userId);
  if (retryAfter !== null) {
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "Too many connection attempts. Please try again later." }, 429);
  }
  const result = await refreshAgentMcpServer(
    c.env.DB,
    mcpKey(c.env),
    userId,
    c.req.param("id"),
    c.req.param("serverId")
  );
  return result.ok
    ? c.json({ server: result.server, skippedTools: result.skippedTools }, 200)
    : c.json({ error: result.error }, result.status);
});

agentsRoutes.delete("/:id/mcp/:serverId", requireCsrfForCookieAuth, async (c) => {
  const deleted = await deleteAgentMcpServer(
    c.env.DB,
    c.get("user").id,
    c.req.param("id"),
    c.req.param("serverId")
  );
  return deleted ? c.body(null, 204) : c.json({ error: "Connection not found" }, 404);
});

agentsRoutes.delete("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const agentUserId = c.req.param("id");

  const owned = await c.env.DB.prepare(
    "SELECT user_id FROM agents WHERE user_id = ?1 AND owner_id = ?2"
  )
    .bind(agentUserId, user.id)
    .first<{ user_id: string }>();
  if (!owned) {
    return c.json({ error: "Agent not found" }, 404);
  }

  await deleteAgents(c.env, user.id, [agentUserId]);
  return c.body(null, 204);
});
