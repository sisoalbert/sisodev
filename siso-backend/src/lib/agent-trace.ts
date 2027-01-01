/**
 * Agent run traces and usage counters, for the admin dashboard (docs/admin.md) and the owner's
 * chat details page (docs/agents.md).
 *
 * - A trace is one agent run: every model call and tool call, with arguments, results and
 *   timings. It is stored in the chat's own ChatRoom Durable Object (`agent_runs`), next to the
 *   messages, so it costs no D1 writes and is deleted with the chat.
 * - Counters are per agent, per UTC day and per metric in D1 (`agent_activity_daily`), for the
 *   overview charts across all agents.
 */

/** Text kept per step; longer values are cut so one run stays a few KB. */
const MAX_STEP_TEXT = 600;
const MAX_STEP_JSON = 2000;
/** Counter rows older than this are deleted by the hourly scheduled run. */
export const AGENT_ACTIVITY_RETENTION_DAYS = 90;

/** A JSON value (what tool arguments and results are once traced). */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type AgentTraceStep =
  | {
      kind: "model";
      /** The model OpenRouter routed to, when the call succeeded. */
      model: string | null;
      ms: number;
      ok: boolean;
      error?: string;
      /** Text the model wrote in this call (cut). */
      text?: string;
      /** Names of the tools it asked for. */
      toolCalls?: string[];
      /** Total tokens and cost of the call, its retry included; absent when none was reported. */
      tokens?: number;
      cost?: number;
    }
  | {
      kind: "tool";
      name: string;
      /** The arguments as the model sent them (parsed when valid JSON, cut). */
      args: JsonValue;
      ok: boolean;
      /** What the tool returned to the model (cut). */
      result: JsonValue;
      ms: number;
    }
  | {
      /** A voice message turned into text before the reply. The text itself stays on the message. */
      kind: "transcription";
      model: string;
      ms: number;
      ok: boolean;
      error?: string;
      cost?: number;
    }
  | { kind: "reminder"; reminderId: string; title: string };

export type AgentRunTrigger = "reply" | "reminder";
export type AgentRunOutcome = 
  | "ok"
  | "fallback"
  | "rate_limited"
  /** The owner has used up their monthly AI limit (lib/ai-limits.ts). */
  | "limit_reached"
  | "not_configured"
  | "error";

export type AgentRun = {
  id: string;
  trigger: AgentRunTrigger;
  startedAt: string;
  durationMs: number;
  /** The newest owner message this run answered. */
  answeredSeq: number | null;
  /** The agent message the run posted. */
  replySeq: number | null;
  outcome: AgentRunOutcome;
  error: string | null;
  modelCalls: number;
  toolCalls: number;
  steps: AgentTraceStep[];
};

/** An AgentRun as a Durable Object returns it over RPC: steps stay the stored JSON text. */
export type StoredAgentRun = Omit<AgentRun, "steps"> & { stepsJson: string };

/** The steps of a stored run; bad JSON gives an empty list. */
export function parseRunSteps(stepsJson: string): AgentTraceStep[] {
  try {
    const parsed: unknown = JSON.parse(stepsJson);
    return Array.isArray(parsed) ? (parsed as AgentTraceStep[]) : [];
  } catch {
    return [];
  }
}

/**
 * A stored run's steps without anything quoted from the chat (text, tool arguments and results,
 * reminder titles), for when one of its messages is deleted. Timings, tokens and costs stay.
 */
export function redactRunSteps(stepsJson: string): string {
  return JSON.stringify(
    parseRunSteps(stepsJson).map((step): AgentTraceStep => {
      switch (step.kind) {
        case "model": {
          const { text: _text, ...rest } = step;
          return rest;
        }
        case "tool":
          return { ...step, args: null, result: null };
        case "transcription":
          return step;
        case "reminder":
          return { ...step, title: "" };
      }
    })
  );
}

export function cutText(value: string, max = MAX_STEP_TEXT): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** A JSON-safe copy of `value` that is at most MAX_STEP_JSON characters when serialised. */
export function cutJson(value: unknown): JsonValue {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    return "[unserialisable]";
  }
  if (text.length <= MAX_STEP_JSON) {
    // Round-tripped, so the result is plain JSON (no undefined, functions or class instances).
    return JSON.parse(text) as JsonValue;
  }
  return { truncated: true, preview: `${text.slice(0, MAX_STEP_JSON)}…` };
}

/** Parsed tool arguments when they are JSON, else the raw (cut) string. */
export function traceArgs(raw: string): JsonValue {
  try {
    return cutJson(raw ? JSON.parse(raw) : {});
  } catch {
    return cutText(raw);
  }
}

/** Tools whose arguments and results carry the text of an agent note (lib/agent-notes.ts). */
const NOTE_TOOLS = new Set(["create_note", "read_note", "update_note", "delete_note"]);
const NOTE_TEXT_KEYS = new Set(["content", "append", "find", "replace"]);

/** `value` with every piece of note text swapped for its length. */
function withoutNoteText(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withoutNoteText);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      NOTE_TEXT_KEYS.has(key) && typeof item === "string"
        ? `[${item.length} characters]`
        : withoutNoteText(item),
    ])
  );
}

/**
 * A tool call's arguments and result as they are stored in a trace. Note text is left out, so a
 * deleted note does not live on in the traces, and so is everything a connected MCP tool was sent
 * or returned.
 */
export function traceToolCall(
  name: string,
  rawArgs: string,
  result: unknown
): { args: JsonValue; result: JsonValue } {
  // Connected MCP tools carry data from the owner's other accounts, which admins must not see.
  if (name.startsWith("mcp_")) {
    const { ok, error } = (result ?? {}) as { ok?: unknown; error?: unknown };
    return { args: `[${rawArgs.length} characters]`, result: cutJson({ ok, error }) };
  }
  if (!NOTE_TOOLS.has(name)) {
    return { args: traceArgs(rawArgs), result: cutJson(result) };
  }
  let args: JsonValue;
  try {
    const parsed: unknown = rawArgs ? JSON.parse(rawArgs) : {};
    args = typeof parsed === "string" ? `[${parsed.length} characters]` : cutJson(withoutNoteText(parsed));
  } catch {
    args = `[${rawArgs.length} characters, not valid JSON]`;
  }
  return { args, result: cutJson(withoutNoteText(result)) };
}

/** The counter increments one run adds. */
export function runMetrics(run: Pick<AgentRun, "trigger" | "outcome" | "steps">): Record<string, number> {
  const metrics: Record<string, number> = {};
  const bump = (key: string, by = 1) => {
    metrics[key] = (metrics[key] ?? 0) + by;
  };
  if (run.trigger === "reminder") {
    bump("reminder_posted");
    return metrics;
  }
  bump("run");
  if (run.outcome !== "ok") {
    bump("fallback");
  }
  for (const step of run.steps) {
    if (step.kind === "model") {
      bump("model_call");
    } else if (step.kind === "tool") {
      bump("tool_call");
      bump(`tool:${step.name}`);
      if (!step.ok) {
        bump("tool_error");
      }
    }
  }
  return metrics;
}

/** Adds one run's counters to today's D1 rows. Best-effort: never throws. */
export async function recordAgentActivity(
  db: D1Database,
  agentUserId: string,
  metrics: Record<string, number>,
  now: Date
): Promise<void> {
  const entries = Object.entries(metrics).filter(([, count]) => count > 0);
  if (entries.length === 0) {
    return;
  }
  const day = now.toISOString().slice(0, 10);
  try {
    await db.batch(
      entries.map(([metric, count]) =>
        db
          .prepare(
            `INSERT INTO agent_activity_daily (day, agent_user_id, metric, count)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (day, agent_user_id, metric) DO UPDATE SET count = count + excluded.count`
          )
          .bind(day, agentUserId, metric.slice(0, 60), count)
      )
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "agent_activity_write_failed",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }
}

/** Deletes counter rows past the retention window; returns how many went. */
export async function pruneAgentActivity(db: D1Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - AGENT_ACTIVITY_RETENTION_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const result = await db.prepare("DELETE FROM agent_activity_daily WHERE day < ?1").bind(cutoff).run();
  return result.meta.changes ?? 0;
}

/** Days covered by the usage numbers shown to admins and owners. */
export const ACTIVITY_DAYS = 30;

/** First day (YYYY-MM-DD) of the activity window, inclusive. */
export function windowStart(now: number): string {
  return new Date(now - (ACTIVITY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

export type MetricRow = { metric: string; count: number };

/** Splits counter rows into named totals and per-tool counts. */
export function summariseMetrics(rows: MetricRow[]) {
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
