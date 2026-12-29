/**
 * What the AI agents' model requests cost, for the Costs tab of the admin dashboard
 * (docs/admin.md). Every request made for an agent's reply, retries included, is one row in D1
 * `agent_model_calls`: IDs, tokens, cost and how it ended, never any text.
 */
import { aiMonth } from "./ai-limits.ts";
import type { ModelAttempt } from "./openrouter.ts";

/** Rows older than this are deleted by the hourly scheduled run. */
export const MODEL_CALL_RETENTION_DAYS = 365;

/** One request, plus which of the run's model calls it was for (1-based; 0 is a transcription). */
export type AgentModelCall = ModelAttempt & { callIndex: number };

/**
 * Saves the requests of one run in a single batch, and adds their cost to what the owner has spent
 * this month (lib/ai-limits.ts). Best-effort: never throws.
 *
 * The owner and chat are looked up as the rows are written, so a reply that finishes after its
 * agent was deleted does not store a link to them again.
 */
export async function recordAgentModelCalls(
  db: D1Database,
  run: { runId: string; agentUserId: string; conversationId: string },
  calls: AgentModelCall[]
): Promise<void> {
  if (calls.length === 0) {
    return;
  }
  const cost = calls.reduce((sum, call) => sum + (call.usage.cost ?? 0), 0);
  try {
    await db.batch([
      ...calls.map((call) =>
        db
          .prepare(
            `INSERT INTO agent_model_calls
               (id, created_at, agent_user_id, owner_id, conversation_id, run_id, call_index, attempt,
                requested_model, model, generation_id, ok, http_status, error, finish_reason,
                duration_ms, prompt_tokens, completion_tokens, total_tokens, cached_tokens,
                cache_write_tokens, reasoning_tokens, cost)
             VALUES (?1, ?2, ?3,
                     (SELECT owner_id FROM agents WHERE user_id = ?3),
                     (SELECT id FROM conversations WHERE id = ?4),
                     ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)`
          )
          .bind(
            crypto.randomUUID(),
            call.startedAt,
            run.agentUserId,
            run.conversationId,
            run.runId,
            call.callIndex,
            call.attempt,
            call.requestedModel,
            call.model,
            call.generationId,
            call.ok ? 1 : 0,
            call.httpStatus,
            call.error,
            call.finishReason,
            call.durationMs,
            call.usage.promptTokens,
            call.usage.completionTokens,
            call.usage.totalTokens,
            call.usage.cachedTokens,
            call.usage.cacheWriteTokens,
            call.usage.reasoningTokens,
            call.usage.cost
          )
      ),
      ...(cost > 0
        ? [
            db
              .prepare(
                `INSERT INTO user_ai_spend (user_id, month, cost)
                 SELECT owner_id, ?2, ?3 FROM agents WHERE user_id = ?1
                 ON CONFLICT (user_id, month) DO UPDATE SET cost = cost + excluded.cost`
              )
              .bind(run.agentUserId, aiMonth(new Date(calls[0].startedAt)), cost),
          ]
        : []),
    ]);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "agent_model_calls_write_failed",
        count: calls.length,
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }
}

/**
 * Unlinks an owner's agents' calls from the owner and the chat. The rows stay so past totals don't
 * change. Run it in the same batch as the deletion, before the `agents` rows go.
 */
export function unlinkOwnerModelCalls(db: D1Database, ownerId: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE agent_model_calls SET owner_id = NULL, conversation_id = NULL
        WHERE agent_user_id IN (SELECT user_id FROM agents WHERE owner_id = ?1)`
    )
    .bind(ownerId);
}

/** Like unlinkOwnerModelCalls, for some agents only. */
export function unlinkAgentModelCalls(db: D1Database, agentUserIds: string[]): D1PreparedStatement {
  const marks = agentUserIds.map((_, index) => `?${index + 1}`).join(", ");
  return db
    .prepare(
      `UPDATE agent_model_calls SET owner_id = NULL, conversation_id = NULL
        WHERE agent_user_id IN (${marks})`
    )
    .bind(...agentUserIds);
}

/**
 * Deletes rows past the retention window; returns how many went. Their cost moves to
 * `accounting_pruned_costs` in the same transaction, so the admin balance does not change.
 */
export async function pruneAgentModelCalls(db: D1Database, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - MODEL_CALL_RETENTION_DAYS * 86_400_000).toISOString();
  const [, deleted] = await db.batch([
    // The EXISTS keeps the usual run, with nothing to prune, from writing a row.
    db
      .prepare(
        `UPDATE accounting_pruned_costs
            SET cost = cost + (SELECT COALESCE(SUM(cost), 0) FROM agent_model_calls WHERE created_at < ?1)
          WHERE id = 1 AND EXISTS (SELECT 1 FROM agent_model_calls WHERE created_at < ?1)`
      )
      .bind(cutoff),
    db.prepare("DELETE FROM agent_model_calls WHERE created_at < ?1").bind(cutoff),
  ]);
  return deleted.meta.changes ?? 0;
}
