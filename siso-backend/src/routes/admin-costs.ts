import { Hono } from "hono";
import { MODEL_CALL_RETENTION_DAYS } from "../lib/agent-costs.ts";
import type { AppEnv } from "../types.ts";

/**
 * Admin API for what the AI agents' model requests cost (docs/admin.md), mounted at
 * /api/v1/admin/costs behind requireAdmin. Reads `agent_model_calls`, which holds IDs and numbers
 * only, so unlike the agent pages nothing here is user content and views are not audited.
 *
 * A NULL token count or cost means OpenRouter did not report it. Sums skip those rows and are null
 * when no row has a value, so "unknown" is never shown as zero.
 */

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 30;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
/** Agents and models returned with the stats, most tokens first. */
const MAX_GROUPS = 50;
const MAX_FILTER_LENGTH = 200;
/** `model` filter value for requests that never reached a model. */
const UNKNOWN_MODEL = "unknown";

function parseIntParam(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;
}

type TotalsRow = {
  calls: number;
  failed: number;
  retries: number;
  replies: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  cached_tokens: number | null;
  cache_write_tokens: number | null;
  reasoning_tokens: number | null;
  cost: number | null;
  calls_with_tokens: number;
  calls_with_cost: number;
  replies_with_tokens: number;
  replies_with_cost: number;
  avg_duration_ms: number | null;
};

type GroupRow = { calls: number; failed: number; total_tokens: number | null; cost: number | null };

const GROUP_COLUMNS = `COUNT(*) AS calls, SUM(m.ok = 0) AS failed,
  SUM(m.total_tokens) AS total_tokens, SUM(m.cost) AS cost`;

const toGroup = (row: GroupRow) => ({
  calls: row.calls,
  failed: row.failed,
  totalTokens: row.total_tokens,
  cost: row.cost,
});

export const adminCostsRoutes = new Hono<AppEnv>();

/** Totals, per day, per agent and per model for the last `days` UTC days, today included. */
adminCostsRoutes.get("/stats", async (c) => {
  const db = c.env.DB;
  const days = parseIntParam(c.req.query("days"), DEFAULT_DAYS, 1, MODEL_CALL_RETENTION_DAYS);
  const now = Date.now();
  const dayKeys = Array.from({ length: days }, (_, i) =>
    new Date(now - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10)
  );
  const since = `${dayKeys[0]}T00:00:00.000Z`;

  const [totals, byDay, byAgent, byModel, first] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS calls,
                COALESCE(SUM(ok = 0), 0) AS failed,
                COALESCE(SUM(attempt > 1), 0) AS retries,
                COUNT(DISTINCT run_id) AS replies,
                SUM(prompt_tokens) AS prompt_tokens,
                SUM(completion_tokens) AS completion_tokens,
                SUM(total_tokens) AS total_tokens,
                SUM(cached_tokens) AS cached_tokens,
                SUM(cache_write_tokens) AS cache_write_tokens,
                SUM(reasoning_tokens) AS reasoning_tokens,
                SUM(cost) AS cost,
                COUNT(total_tokens) AS calls_with_tokens,
                COUNT(cost) AS calls_with_cost,
                COUNT(DISTINCT CASE WHEN total_tokens IS NOT NULL THEN run_id END) AS replies_with_tokens,
                COUNT(DISTINCT CASE WHEN cost IS NOT NULL THEN run_id END) AS replies_with_cost,
                AVG(CASE WHEN ok = 1 THEN duration_ms END) AS avg_duration_ms
           FROM agent_model_calls WHERE created_at >= ?1`
      )
      .bind(since),
    db
      .prepare(
        `SELECT substr(m.created_at, 1, 10) AS day, ${GROUP_COLUMNS}
           FROM agent_model_calls m WHERE m.created_at >= ?1 GROUP BY day`
      )
      .bind(since),
    db
      .prepare(
        `SELECT m.agent_user_id, a.name, u.username AS handle, ${GROUP_COLUMNS}
           FROM agent_model_calls m
           LEFT JOIN agents a ON a.user_id = m.agent_user_id
           LEFT JOIN users u ON u.id = a.user_id
          WHERE m.created_at >= ?1
          GROUP BY m.agent_user_id
          ORDER BY total_tokens DESC, calls DESC, m.agent_user_id LIMIT ${MAX_GROUPS}`
      )
      .bind(since),
    db
      .prepare(
        `SELECT m.model, ${GROUP_COLUMNS}
           FROM agent_model_calls m WHERE m.created_at >= ?1
          GROUP BY m.model ORDER BY total_tokens DESC, calls DESC, m.model LIMIT ${MAX_GROUPS}`
      )
      .bind(since),
    db.prepare("SELECT MIN(created_at) AS first_at FROM agent_model_calls"),
  ]);

  const t = totals.results[0] as TotalsRow;
  const dayRows = new Map(
    (byDay.results as (GroupRow & { day: string })[]).map((row) => [row.day, row])
  );
  const average = (sum: number | null, count: number) =>
    sum === null || count === 0 ? null : sum / count;

  return c.json(
    {
      days,
      retentionDays: MODEL_CALL_RETENTION_DAYS,
      /** The oldest recorded call, or null when nothing has been recorded yet. */
      recordedSince: (first.results[0] as { first_at: string | null }).first_at,
      totals: {
        calls: t.calls,
        failed: t.failed,
        retries: t.retries,
        /** Agent replies that called the model at least once. */
        replies: t.replies,
        promptTokens: t.prompt_tokens,
        completionTokens: t.completion_tokens,
        totalTokens: t.total_tokens,
        cachedTokens: t.cached_tokens,
        cacheWriteTokens: t.cache_write_tokens,
        reasoningTokens: t.reasoning_tokens,
        cost: t.cost,
        /** Calls that reported tokens or a cost; the sums above cover only these. */
        callsWithTokens: t.calls_with_tokens,
        callsWithCost: t.calls_with_cost,
        avgTokensPerReply: average(t.total_tokens, t.replies_with_tokens),
        avgCostPerReply: average(t.cost, t.replies_with_cost),
        /** Successful calls only: a failure can be instant or a full timeout. */
        avgDurationMs: t.avg_duration_ms,
      },
      byDay: dayKeys.map((day) => {
        const row = dayRows.get(day);
        return {
          day,
          ...(row ? toGroup(row) : { calls: 0, failed: 0, totalTokens: null, cost: null }),
        };
      }),
      byAgent: (
        byAgent.results as (GroupRow & {
          agent_user_id: string;
          name: string | null;
          handle: string | null;
        })[]
      ).map((row) => ({
        agentUserId: row.agent_user_id,
        /** Null when the agent has been deleted. */
        name: row.name,
        handle: row.handle,
        ...toGroup(row),
      })),
      byModel: (byModel.results as (GroupRow & { model: string | null })[]).map((row) => ({
        /** Null for calls that failed before OpenRouter named a model. */
        model: row.model,
        ...toGroup(row),
      })),
    },
    200
  );
});

type CallRow = {
  id: string;
  created_at: string;
  agent_user_id: string;
  agent_name: string | null;
  agent_handle: string | null;
  owner_id: string | null;
  conversation_id: string | null;
  run_id: string;
  call_index: number;
  attempt: number;
  requested_model: string;
  model: string | null;
  generation_id: string | null;
  ok: number;
  http_status: number | null;
  error: string | null;
  finish_reason: string | null;
  duration_ms: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  cached_tokens: number | null;
  cache_write_tokens: number | null;
  reasoning_tokens: number | null;
  cost: number | null;
};

/** `<created_at>~<id>` of the last row shown; the id breaks ties between equal timestamps. */
function parseCursor(raw: string): { createdAt: string; id: string } | null {
  const [createdAt, id, ...rest] = raw.split("~");
  return id && rest.length === 0 && !Number.isNaN(Date.parse(createdAt)) ? { createdAt, id } : null;
}

/** Every recorded call, newest first. `status` is `ok` or `failed`; `before` is `nextBefore`. */
adminCostsRoutes.get("/calls", async (c) => {
  const agent = c.req.query("agent");
  const model = c.req.query("model");
  const status = c.req.query("status");
  const before = c.req.query("before");
  const limit = parseIntParam(c.req.query("limit"), DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);

  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (value: unknown) => `?${params.push(value)}`;
  if (agent) {
    where.push(`m.agent_user_id = ${bind(agent.slice(0, MAX_FILTER_LENGTH))}`);
  }
  if (model === UNKNOWN_MODEL) {
    where.push("m.model IS NULL");
  } else if (model) {
    where.push(`m.model = ${bind(model.slice(0, MAX_FILTER_LENGTH))}`);
  }
  if (status === "ok" || status === "failed") {
    where.push(`m.ok = ${status === "ok" ? 1 : 0}`);
  }
  if (before) {
    // Rejected rather than ignored: ignoring it would show the first page again.
    const cursor = parseCursor(before);
    if (!cursor) {
      return c.json({ error: "Invalid cursor" }, 400);
    }
    where.push(`(m.created_at, m.id) < (${bind(cursor.createdAt)}, ${bind(cursor.id)})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const { results } = await c.env.DB.prepare(
    `SELECT m.*, a.name AS agent_name, u.username AS agent_handle
       FROM agent_model_calls m
       LEFT JOIN agents a ON a.user_id = m.agent_user_id
       LEFT JOIN users u ON u.id = a.user_id
       ${whereSql}
      ORDER BY m.created_at DESC, m.id DESC LIMIT ${limit + 1}`
  )
    .bind(...params)
    .all<CallRow>();

  const page = results.slice(0, limit);
  const last = page.at(-1);
  return c.json(
    {
      calls: page.map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        /** `name` is null when the agent has been deleted. */
        agent: { userId: row.agent_user_id, name: row.agent_name, handle: row.agent_handle },
        ownerId: row.owner_id,
        conversationId: row.conversation_id,
        runId: row.run_id,
        callIndex: row.call_index,
        attempt: row.attempt,
        requestedModel: row.requested_model,
        model: row.model,
        generationId: row.generation_id,
        ok: row.ok === 1,
        httpStatus: row.http_status,
        error: row.error,
        finishReason: row.finish_reason,
        durationMs: row.duration_ms,
        promptTokens: row.prompt_tokens,
        completionTokens: row.completion_tokens,
        totalTokens: row.total_tokens,
        cachedTokens: row.cached_tokens,
        cacheWriteTokens: row.cache_write_tokens,
        reasoningTokens: row.reasoning_tokens,
        cost: row.cost,
      })),
      nextBefore: results.length > limit && last ? `${last.created_at}~${last.id}` : null,
    },
    200
  );
});
