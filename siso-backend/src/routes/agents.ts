import { Hono } from "hono";
import { loadAgentMemory, MAX_MEMORY_LENGTH, validateMemoryInput } from "../lib/agent-memory.ts";
import {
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
import { isUniqueConstraintError } from "../lib/usernames.ts";
import {
  MAX_AGENT_BODY_BYTES,
  readBoundedJson,
  validateAgentInput,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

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
        `INSERT INTO agents (user_id, owner_id, name, description, instructions, color, eyes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`
      ).bind(
        agentUserId,
        user.id,
        validated.name,
        validated.description,
        validated.instructions,
        validated.color,
        validated.eyes,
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
