import { SELF, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Agent } from "../src/lib/agents.ts";
import type { ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";
import { runDueReminders } from "../src/lib/reminders.ts";

const AUTH = "http://localhost/api/v1/auth";
const AGENTS = "http://localhost/api/v1/agents";
const CHATS = "http://localhost/api/v1/chats";
const ADMIN = "http://localhost/api/v1/admin/agents";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<{ id: string; token: string }> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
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

type ModelStep = { content?: string; toolCalls?: Array<{ name: string; args: Record<string, unknown> }> };

type TraceStep = { kind: string; name?: string; ok?: boolean; args?: unknown; result?: unknown; model?: string | null };
type Run = {
  trigger: string;
  outcome: string;
  replySeq: number | null;
  answeredSeq: number | null;
  modelCalls: number;
  toolCalls: number;
  steps: TraceStep[];
};

describe("admin agents", () => {
  const realFetch = globalThis.fetch;
  let script: ModelStep[];

  beforeEach(async () => {
    ipCounter = 0;
    script = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      const step = script.shift() ?? { content: "Okay." };
      return Response.json({
        model: "mock/free-model",
        choices: [
          {
            message: {
              content: step.content ?? "",
              tool_calls: step.toolCalls?.map((call, index) => ({
                id: `call_${index}`,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
          },
        ],
      });
    }) as typeof fetch;

    await env.DB.batch([
      env.DB.prepare("DELETE FROM agent_activity_daily"),
      env.DB.prepare("DELETE FROM reminders"),
      env.DB.prepare("DELETE FROM conversations"),
      env.DB.prepare("DELETE FROM notifications"),
      env.DB.prepare("DELETE FROM audit_events"),
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** An owner with an agent that has answered one message with a reminder tool call. */
  async function setUp() {
    const owner = await register("owner@example.com");
    const admin = await register("admin@example.com");
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?1").bind(admin.id).run();

    const created = await api(AGENTS, owner.token, "POST", {
      name: "Reading Coach",
      handle: "reading_coach",
      instructions: "Be brief.",
      color: "green",
      eyes: 1,
    });
    const agent = ((await created.json()) as { agent: Agent }).agent;
    const chat = await api(`${CHATS}/direct`, owner.token, "POST", { peerUserId: agent.userId });
    const conversation = ((await chat.json()) as { conversation: ConversationSummary }).conversation;

    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Read a book", time: "15:00", repeat: "daily" } }] },
      { content: "Done, every day at 15:00." },
    ];
    await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Remind me to read at 3pm daily" });
    await runDurableObjectAlarm(env.CHAT_ROOMS.getByName(conversation.id));
    return { owner, admin, agent, conversation };
  }

  it("is admin-only", async () => {
    const { owner, agent, conversation } = await setUp();
    for (const url of [
      ADMIN,
      `${ADMIN}/stats`,
      `${ADMIN}/${agent.userId}`,
      `${ADMIN}/${agent.userId}/conversations/${conversation.id}`,
    ]) {
      expect((await api(url, owner.token)).status).toBe(403);
    }
    expect((await SELF.fetch(ADMIN)).status).toBe(401);
  });

  it("shows the owner, and only the owner, their agent's details", async () => {
    const { owner, admin, agent } = await setUp();
    expect((await SELF.fetch(`${AGENTS}/${agent.userId}`)).status).toBe(401);
    // Another account gets the same answer as for an agent that does not exist, even an admin.
    expect((await api(`${AGENTS}/${agent.userId}`, admin.token)).status).toBe(404);

    const res = await api(`${AGENTS}/${agent.userId}`, owner.token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agent: { name: string; handle: string; instructions: string; memory: string };
      environment: { model: string; timeZone: string };
      capabilities: { name: string; uses: number }[];
      usage: { runs: number; toolCalls: number; fallbacks: number };
      scheduledReminders: number;
      runs: Record<string, unknown>[];
    };
    expect(body.agent).toMatchObject({
      name: "Reading Coach",
      handle: "reading_coach",
      instructions: "Be brief.",
      memory: "",
    });
    expect(body.environment).toMatchObject({
      model: "mistralai/mistral-5-flash",
      modelName: "Mistral 5 Flash",
      timeZone: "UTC",
    });
    expect(body.capabilities).toContainEqual({ name: "create_reminder", uses: 1 });
    expect(body.capabilities).toContainEqual({ name: "add_memory", uses: 0 });
    expect(body.usage).toMatchObject({ runs: 1, toolCalls: 1, fallbacks: 0 });
    expect(body.scheduledReminders).toBe(1);
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      trigger: "reply",
      outcome: "ok",
      modelCalls: 2,
      model: "mock/free-model",
      tools: [{ name: "create_reminder", ok: true }],
    });
    expect(body.runs[0]).not.toHaveProperty("error");
  });

  it("shows details for an agent that has no chat yet", async () => {
    const owner = await register("new@example.com");
    const created = await api(AGENTS, owner.token, "POST", {
      name: "Fresh",
      handle: "fresh_agent",
      color: "blue",
      eyes: 0,
    });
    const agent = ((await created.json()) as { agent: Agent }).agent;
    const res = await api(`${AGENTS}/${agent.userId}`, owner.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ usage: { runs: 0 }, scheduledReminders: 0, runs: [] });
  });

  it("counts runs, model calls and tool calls", async () => {
    const { admin } = await setUp();
    const stats = (await (await api(`${ADMIN}/stats`, admin.token)).json()) as {
      agents: number;
      owners: number;
      chats: number;
      last30d: { runs: number; modelCalls: number; toolCalls: number; fallbacks: number };
      toolUsage30d: { tool: string; count: number }[];
      runsByDay: { day: string; count: number }[];
      chatReminders: { status: string; count: number }[];
    };
    expect(stats).toMatchObject({ agents: 1, owners: 1, chats: 1 });
    expect(stats.last30d).toMatchObject({ runs: 1, modelCalls: 2, toolCalls: 1, fallbacks: 0 });
    expect(stats.toolUsage30d).toEqual([{ tool: "create_reminder", count: 1 }]);
    expect(stats.runsByDay).toHaveLength(30);
    expect(stats.runsByDay.at(-1)?.count).toBe(1);
    expect(stats.chatReminders).toEqual([{ status: "scheduled", count: 1 }]);
  });

  it("lists agents with their owner and usage, and searches by owner email", async () => {
    const { admin, agent, conversation } = await setUp();
    const list = (await (await api(ADMIN, admin.token)).json()) as {
      agents: Array<Record<string, unknown>>;
      total: number;
    };
    expect(list.total).toBe(1);
    expect(list.agents[0]).toMatchObject({
      userId: agent.userId,
      name: "Reading Coach",
      handle: "reading_coach",
      owner: { email: "owner@example.com" },
      conversationId: conversation.id,
      scheduledReminders: 1,
      runs30d: 1,
      toolCalls30d: 1,
    });
    const miss = (await (await api(`${ADMIN}?q=nobody`, admin.token)).json()) as { total: number };
    expect(miss.total).toBe(0);
    const hit = (await (await api(`${ADMIN}?q=owner%40`, admin.token)).json()) as { total: number };
    expect(hit.total).toBe(1);
  });

  it("shows an agent's persona, memory and reminders, and audits the view", async () => {
    const { owner, admin, agent } = await setUp();
    const res = await api(`${ADMIN}/${agent.userId}`, admin.token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agent: { instructions: string; memory: string };
      owner: { id: string };
      reminders: { title: string; repeat: string }[];
      conversations: unknown[];
    };
    expect(body.agent.instructions).toBe("Be brief.");
    expect(body.owner.id).toBe(owner.id);
    expect(body.reminders).toMatchObject([{ title: "Read a book", repeat: "daily" }]);
    expect(body.conversations).toHaveLength(1);

    const audit = await env.DB.prepare("SELECT event FROM audit_events WHERE user_id = ?1 AND event LIKE 'admin_%'")
      .bind(owner.id)
      .all<{ event: string }>();
    expect(audit.results.map((r) => r.event)).toEqual(["admin_viewed_agent"]);
    expect((await api(`${ADMIN}/nope`, admin.token)).status).toBe(404);
  });

  it("returns the thread with the trace of each run, and audits the first page", async () => {
    const { owner, admin, agent, conversation } = await setUp();
    // A reminder delivery adds a second, model-free run.
    const reminder = await env.DB.prepare("SELECT remind_at FROM reminders").first<{ remind_at: string }>();
    await runDueReminders(env, new Date(Date.parse(reminder!.remind_at) + 1000));

    const res = await api(`${ADMIN}/${agent.userId}/conversations/${conversation.id}`, admin.token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      messages: { seq: number; senderId: string; text: string }[];
      runs: Run[];
      hasMore: boolean;
    };
    expect(body.messages.map((m) => m.text)).toEqual([
      expect.stringMatching(/^⏰ Reminder: Read a book\n/),
      "Done, every day at 15:00.",
      "Remind me to read at 3pm daily",
    ]);
    expect(body.hasMore).toBe(false);

    const [reply, posted] = body.runs;
    expect(reply).toMatchObject({ trigger: "reply", outcome: "ok", modelCalls: 2, toolCalls: 1 });
    expect(reply.replySeq).toBe(body.messages[1].seq);
    expect(reply.answeredSeq).toBe(body.messages[2].seq);
    expect(reply.steps.map((s) => s.kind)).toEqual(["model", "tool", "model"]);
    expect(reply.steps[0].model).toBe("mock/free-model");
    expect(reply.steps[1]).toMatchObject({
      kind: "tool",
      name: "create_reminder",
      ok: true,
      args: { title: "Read a book", time: "15:00", repeat: "daily" },
    });
    expect(JSON.stringify(reply.steps[1].result)).toContain("Saved reminder");
    expect(posted).toMatchObject({ trigger: "reminder", outcome: "ok", replySeq: body.messages[0].seq });

    // Paging back does not log a second view.
    await api(`${ADMIN}/${agent.userId}/conversations/${conversation.id}?before=2`, admin.token);
    const audit = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE user_id = ?1 AND event = 'admin_viewed_agent_chat'"
    )
      .bind(owner.id)
      .first<{ n: number }>();
    expect(audit?.n).toBe(1);
  });

  it("counts all-time history from the chat itself, including untraced activity", async () => {
    const { owner, admin, agent, conversation } = await setUp();
    const reminder = await env.DB.prepare("SELECT remind_at FROM reminders").first<{ remind_at: string }>();
    await runDueReminders(env, new Date(Date.parse(reminder!.remind_at) + 1000));
    // Activity from before tracing existed: no runs or counters, only messages and D1 rows.
    await runInDurableObject(env.CHAT_ROOMS.getByName(conversation.id), async (_instance, state) => {
      state.storage.sql.exec("DELETE FROM agent_runs");
    });
    await env.DB.prepare("DELETE FROM agent_activity_daily").run();
    await env.DB.prepare("UPDATE agents SET memory_md = ?2 WHERE user_id = ?1")
      .bind(agent.userId, "- [abc123] 2026-12-19: Likes tea\nWritten by the owner")
      .run();

    const body = (await (await api(`${ADMIN}/${agent.userId}`, admin.token)).json()) as {
      history: {
        ownerMessages: number;
        agentReplies: number;
        reminderPosts: number;
        remindersCreated: number;
        memoryFactsByAgent: number;
        tracedRuns: number;
        tracingSince: string | null;
        messagesByDay: { day: string; owner: number; agent: number }[];
      };
      last30d: { runs: number };
    };
    expect(body.last30d.runs).toBe(0);
    expect(body.history).toMatchObject({
      ownerMessages: 1,
      agentReplies: 1,
      reminderPosts: 1,
      remindersCreated: 1,
      memoryFactsByAgent: 1,
      tracedRuns: 0,
      tracingSince: null,
    });
    expect(body.history.messagesByDay).toHaveLength(30);
    expect(body.history.messagesByDay.reduce((sum, d) => sum + d.owner + d.agent, 0)).toBe(3);

    const stats = (await (await api(`${ADMIN}/stats`, admin.token)).json()) as {
      tracingSince: string | null;
      remindersCreated: number;
      activeChats7d: number;
    };
    expect(stats).toMatchObject({ tracingSince: null, remindersCreated: 1, activeChats7d: 1 });

    // The owner's user page lists the agent.
    const user = (await (await api(`http://localhost/api/v1/admin/users/${owner.id}`, admin.token)).json()) as {
      agents: { userId: string; messages: number; scheduledReminders: number }[];
    };
    expect(user.agents).toMatchObject([{ userId: agent.userId, messages: 3, scheduledReminders: 1 }]);
  });

  it("only opens chats the agent takes part in", async () => {
    const { owner, admin, agent } = await setUp();
    const other = await register("other@example.com");
    const people = await api(`${CHATS}/direct`, owner.token, "POST", { peerUserId: other.id });
    const peopleChat = ((await people.json()) as { conversation: ConversationSummary }).conversation;
    const res = await api(`${ADMIN}/${agent.userId}/conversations/${peopleChat.id}`, admin.token);
    expect(res.status).toBe(404);
  });

  it("records a failed reply as a fallback run", async () => {
    const { owner, admin, agent, conversation } = await setUp();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return url === OPENROUTER_API_URL ? new Response("down", { status: 500 }) : realFetch(input, init);
    }) as typeof fetch;
    await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Hello?" });
    await runDurableObjectAlarm(env.CHAT_ROOMS.getByName(conversation.id));

    const body = (await (
      await api(`${ADMIN}/${agent.userId}/conversations/${conversation.id}`, admin.token)
    ).json()) as { runs: Run[] };
    const last = body.runs.at(-1)!;
    expect(last.outcome).toBe("fallback");
    expect(last.steps[0]).toMatchObject({ kind: "model", ok: false });
  });
});
