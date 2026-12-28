import { createScheduledController, env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { recordAgentModelCalls } from "../src/lib/agent-costs.ts";
import type { Agent } from "../src/lib/agents.ts";
import type { ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";

const API = "http://localhost/api/v1";
const COSTS = `${API}/admin/costs`;
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<{ id: string; token: string }> {
  ipCounter += 1;
  const res = await SELF.fetch(`${API}/auth/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `198.51.100.${(ipCounter % 240) + 1}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  return { id: body.user.id, token: body.sessionToken };
}

function api(url: string, token: string, method = "GET", body?: unknown): Promise<Response> {
  return SELF.fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function get<T>(url: string, token: string): Promise<T> {
  const res = await api(url, token);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

type StoredCall = Record<string, string | number | null>;

const storedCalls = async () =>
  (
    await env.DB.prepare(
      "SELECT * FROM agent_model_calls ORDER BY call_index, attempt"
    ).all<StoredCall>()
  ).results;

type Call = { id: string; createdAt: string; agent: { userId: string; name: string | null }; ok: boolean };
type CallPage = { calls: Call[]; nextBefore: string | null };
type Stats = {
  recordedSince: string | null;
  totals: Record<string, number | null>;
  byDay: { day: string; calls: number; totalTokens: number | null; cost: number | null }[];
  byAgent: { agentUserId: string; name: string | null; calls: number; totalTokens: number | null }[];
  byModel: { model: string | null; calls: number; failed: number }[];
};

const answer = (content: string, extra: Record<string, unknown> = {}) =>
  Response.json({ model: "mock/free-model", choices: [{ message: { content }, finish_reason: "stop" }], ...extra });

const toolCall = (extra: Record<string, unknown> = {}) =>
  Response.json({
    model: "mock/tool-model",
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: "",
          tool_calls: [{ id: "c1", type: "function", function: { name: "list_reminders", arguments: "{}" } }],
        },
      },
    ],
    ...extra,
  });

const USAGE = {
  prompt_tokens: 100,
  completion_tokens: 20,
  total_tokens: 120,
  prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 30 },
  completion_tokens_details: { reasoning_tokens: 5 },
  cost: 0.00012,
};

describe("agent model call costs", () => {
  const realFetch = globalThis.fetch;
  let script: Array<() => Response>;

  beforeEach(async () => {
    ipCounter = 0;
    script = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      return (script.shift() ?? (() => answer("Okay.")))();
    }) as typeof fetch;

    await env.DB.batch(
      [
        "agent_model_calls",
        "agent_activity_daily",
        "reminders",
        "conversations",
        "notifications",
        "audit_events",
        "agents",
        "sessions",
        "rate_limits",
        "users",
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`))
    );
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
  });

  async function setUp() {
    const owner = await register("owner@example.com");
    const admin = await register("admin@example.com");
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?1").bind(admin.id).run();
    const created = await api(`${API}/agents`, owner.token, "POST", {
      name: "Reading Coach",
      handle: "reading_coach",
      color: "green",
      eyes: 1,
    });
    const agent = ((await created.json()) as { agent: Agent }).agent;
    const chat = await api(`${API}/chats/direct`, owner.token, "POST", { peerUserId: agent.userId });
    const conversation = ((await chat.json()) as { conversation: ConversationSummary }).conversation;

    /** Sends the agent a message, answers it from `responses`, and returns the newest message. */
    const ask = async (...responses: Array<() => Response>): Promise<string> => {
      script = responses;
      const messages = `${API}/chats/${conversation.id}/messages`;
      await api(messages, owner.token, "POST", { text: "Secret question" });
      await runDurableObjectAlarm(env.CHAT_ROOMS.getByName(conversation.id));
      const body = await get<{ messages: { text: string }[] }>(messages, owner.token);
      return body.messages[0].text;
    };
    return { owner, admin, agent, conversation, ask };
  }

  /** Inserts a finished call directly, for paging and window tests. */
  async function insertCall(id: string, createdAt: string, agentUserId = "gone-agent", ok = 1) {
    await env.DB.prepare(
      `INSERT INTO agent_model_calls (id, created_at, agent_user_id, run_id, call_index, attempt,
         requested_model, ok, duration_ms) VALUES (?1, ?2, ?3, ?1, 1, 1, 'openrouter/free', ?4, 10)`
    )
      .bind(id, createdAt, agentUserId, ok)
      .run();
  }

  it("records the tokens and cost of every call of a reply, and no text", async () => {
    const { owner, agent, conversation, ask } = await setUp();
    const reply = await ask(
      () => toolCall({ id: "gen-1", usage: USAGE }),
      () => answer("Private answer", { id: "gen-2", usage: { ...USAGE, cost: 0 } })
    );
    expect(reply).toBe("Private answer");

    const calls = await storedCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      agent_user_id: agent.userId,
      owner_id: owner.id,
      conversation_id: conversation.id,
      call_index: 1,
      attempt: 1,
      requested_model: "mistralai/mistral-5-flash",
      model: "mock/tool-model",
      generation_id: "gen-1",
      ok: 1,
      http_status: 200,
      error: null,
      finish_reason: "tool_calls",
      prompt_tokens: 100,
      completion_tokens: 20,
      total_tokens: 120,
      cached_tokens: 40,
      cache_write_tokens: 30,
      reasoning_tokens: 5,
      cost: 0.00012,
    });
    // A reported zero stays zero.
    expect(calls[1]).toMatchObject({ call_index: 2, generation_id: "gen-2", cost: 0 });
    expect(calls[1].run_id).toBe(calls[0].run_id);
    expect(JSON.stringify(calls)).not.toMatch(/Private answer|Secret question/);
  });

  it("stores missing or senseless usage as unknown, not zero", async () => {
    const { admin, ask } = await setUp();
    await ask(() => answer("No usage"));
    await ask(() => answer("Bad usage", { usage: { prompt_tokens: -5, total_tokens: "9", cost: -1 } }));
    for (const call of await storedCalls()) {
      expect(call).toMatchObject({ ok: 1, prompt_tokens: null, total_tokens: null, cache_write_tokens: null, cost: null });
    }
    const { totals } = await get<Stats>(`${COSTS}/stats`, admin.token);
    expect(totals).toMatchObject({ calls: 2, totalTokens: null, cost: null, avgCostPerReply: null });
  });

  it("records a failed first try and its retry, with what the failure used", async () => {
    const { ask } = await setUp();
    await ask(
      () => answer("", { id: "gen-empty", usage: USAGE }),
      () => answer("Second time lucky", { usage: USAGE })
    );
    const calls = await storedCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      call_index: 1,
      attempt: 1,
      ok: 0,
      http_status: 200,
      error: "empty_response",
      generation_id: "gen-empty",
      total_tokens: 120,
    });
    expect(calls[1]).toMatchObject({ call_index: 1, attempt: 2, ok: 1, error: null });
  });

  it("records failed calls with a code, never the provider's message", async () => {
    const { ask } = await setUp();
    await ask(() => new Response("you said: Secret question", { status: 429 }));
    await ask(
      () => {
        throw new TypeError("connection lost");
      },
      () => Response.json({ error: { code: 502, message: "Secret question" } })
    );
    const calls = await storedCalls();
    expect(calls.map((call) => [call.error, call.http_status, call.ok]).sort()).toEqual([
      ["http_error", 429, 0],
      ["network_error", null, 0],
      ["upstream_error", 200, 0],
    ]);
    expect(JSON.stringify(calls)).not.toContain("Secret question");
  });

  it("keeps the calls already made when a run crashes partway", async () => {
    const { ask } = await setUp();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    let modelCalls = 0;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      // 60 s is the budget of one agent model call; the second one blows up.
      if (ms === 60_000 && ++modelCalls === 2) {
        throw new Error("crash");
      }
      return timeout(ms);
    });
    await ask(() => toolCall({ usage: USAGE }));
    expect(modelCalls).toBe(2);
    expect(await storedCalls()).toMatchObject([{ call_index: 1, ok: 1, total_tokens: 120 }]);
  });

  it("still replies when the calls cannot be saved", async () => {
    const { ask } = await setUp();
    await env.DB.prepare("ALTER TABLE agent_model_calls RENAME TO agent_model_calls_away").run();
    try {
      expect(await ask(() => answer("Still here"))).toBe("Still here");
    } finally {
      await env.DB.prepare("ALTER TABLE agent_model_calls_away RENAME TO agent_model_calls").run();
    }
    expect(await storedCalls()).toHaveLength(0);
  });

  it("is admin-only", async () => {
    const { owner } = await setUp();
    for (const url of [`${COSTS}/stats`, `${COSTS}/calls`]) {
      expect((await SELF.fetch(url)).status).toBe(401);
      expect((await api(url, owner.token)).status).toBe(403);
    }
  });

  it("sums totals per day, agent and model", async () => {
    const { admin, agent, ask } = await setUp();
    await ask(() => toolCall({ usage: USAGE }), () => answer("Done", { usage: USAGE }));
    await ask(() => new Response("busy", { status: 429 }));
    await insertCall("old", new Date(Date.now() - 40 * 86_400_000).toISOString());

    const stats = await get<Stats>(`${COSTS}/stats?days=7`, admin.token);
    expect(stats.totals).toMatchObject({
      calls: 3,
      failed: 1,
      retries: 0,
      replies: 2,
      promptTokens: 200,
      completionTokens: 40,
      totalTokens: 240,
      cacheWriteTokens: 60,
      callsWithTokens: 2,
      callsWithCost: 2,
      // Over the one reply that reported tokens, not both.
      avgTokensPerReply: 240,
    });
    expect(stats.totals.cost).toBeCloseTo(0.00024, 10);
    expect(stats.byDay).toHaveLength(7);
    expect(stats.byDay.at(-1)).toMatchObject({ calls: 3, totalTokens: 240 });
    expect(stats.byDay[0]).toMatchObject({ calls: 0, totalTokens: null, cost: null });
    expect(stats.byAgent).toMatchObject([
      { agentUserId: agent.userId, name: "Reading Coach", calls: 3, totalTokens: 240 },
    ]);
    expect(stats.byModel).toHaveLength(3);
    expect(stats.byModel).toContainEqual(expect.objectContaining({ model: null, calls: 1, failed: 1 }));
    expect(Date.parse(stats.recordedSince!)).toBeLessThan(Date.now() - 39 * 86_400_000);

    const month = await get<Stats>(`${COSTS}/stats?days=90`, admin.token);
    expect(month.totals.calls).toBe(4);
  });

  it("pages through calls that share a timestamp without gaps or repeats", async () => {
    const { admin } = await setUp();
    const at = "2026-12-20T10:00:00.000Z";
    for (const id of ["a", "b", "c", "d", "e"]) {
      await insertCall(id, at);
    }
    const seen: string[] = [];
    let before: string | null = null;
    do {
      const query: string = before ? `&before=${encodeURIComponent(before)}` : "";
      const page: CallPage = await get<CallPage>(`${COSTS}/calls?limit=2${query}`, admin.token);
      seen.push(...page.calls.map((call) => call.id));
      before = page.nextBefore;
    } while (before);
    expect(seen).toEqual(["e", "d", "c", "b", "a"]);
    expect((await api(`${COSTS}/calls?before=nonsense`, admin.token)).status).toBe(400);
  });

  it("filters calls by agent, model and result", async () => {
    const { admin, agent, ask } = await setUp();
    await ask(() => answer("Hi", { usage: USAGE }));
    await insertCall("failed", "2026-12-20T10:00:00.000Z", "gone-agent", 0);
    const list = async (query: string) =>
      (await get<CallPage>(`${COSTS}/calls?${query}`, admin.token)).calls;

    expect(await list("")).toHaveLength(2);
    expect(await list(`agent=${agent.userId}`)).toMatchObject([
      { ok: true, agent: { name: "Reading Coach", handle: "reading_coach" }, totalTokens: 120, cacheWriteTokens: 30 },
    ]);
    expect(await list("status=failed")).toMatchObject([{ id: "failed", agent: { name: null } }]);
    expect(await list("model=mock%2Ffree-model")).toHaveLength(1);
    expect(await list("model=unknown")).toMatchObject([{ id: "failed" }]);
  });

  it("prunes calls after 365 days in the hourly run", async () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
    await insertCall("expired", daysAgo(366));
    await insertCall("kept", daysAgo(364));
    await worker.scheduled(createScheduledController({ scheduledTime: now, cron: "* * * * *" }), env as never);
    expect((await storedCalls()).map((call) => call.id)).toEqual(["kept"]);
  });

  it("keeps a deleted agent's costs without the owner or chat", async () => {
    const { owner, admin, agent, conversation, ask } = await setUp();
    await ask(() => answer("Hi", { usage: USAGE }));
    expect((await api(`${API}/agents/${agent.userId}`, owner.token, "DELETE")).status).toBe(204);

    const unlinked = { agent_user_id: agent.userId, owner_id: null, conversation_id: null, total_tokens: 120 };
    expect(await storedCalls()).toMatchObject([unlinked]);
    const stats = await get<Stats>(`${COSTS}/stats`, admin.token);
    expect(stats.totals.totalTokens).toBe(120);
    expect(stats.byAgent).toMatchObject([{ agentUserId: agent.userId, name: null }]);

    // A reply that was still running when the agent went must not store the link again.
    const [call] = await storedCalls();
    await recordAgentModelCalls(
      env.DB,
      { runId: "late", agentUserId: agent.userId, conversationId: conversation.id },
      [
        {
          startedAt: String(call.created_at),
          durationMs: 1,
          attempt: 1,
          callIndex: 1,
          requestedModel: "openrouter/free",
          model: null,
          generationId: null,
          ok: true,
          httpStatus: 200,
          error: null,
          finishReason: null,
          usage: {
            promptTokens: 100,
            completionTokens: 20,
            totalTokens: 120,
            cachedTokens: null,
            cacheWriteTokens: null,
            reasoningTokens: null,
            cost: null,
          },
        },
      ]
    );
    expect(await storedCalls()).toMatchObject([unlinked, unlinked]);
  });

  it("unlinks the calls when the owner's account is deleted", async () => {
    const { owner, agent, ask } = await setUp();
    await ask(() => answer("Hi", { usage: USAGE }));
    const res = await api(`${API}/auth/me`, owner.token, "DELETE", { password: PASSWORD });
    expect(res.ok).toBe(true);
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE id = ?1").bind(agent.userId).first()).toBeNull();
    expect(await storedCalls()).toMatchObject([
      { agent_user_id: agent.userId, owner_id: null, conversation_id: null, total_tokens: 120 },
    ]);
  });
});
