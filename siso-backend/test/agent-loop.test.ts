/** How the agent loop behaves when it is interrupted, fails or hits its limits (docs/agents.md). */
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRoom } from "../src/durable-objects/chat-room.ts";
import type { Agent } from "../src/lib/agents.ts";
import type { ChatMessage, ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";

const AUTH = "http://localhost/api/v1/auth";
const AGENTS = "http://localhost/api/v1/agents";
const USERS = "http://localhost/api/v1/users";
const CHATS = "http://localhost/api/v1/chats";
const PASSWORD = "StrongPassword123!";
const SAST = "Africa/Johannesburg";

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

async function createAgent(token: string, handle = "reading_coach"): Promise<Agent> {
  const res = await api(AGENTS, token, "POST", {
    name: "Reading Coach",
    handle,
    color: "green",
    eyes: 1,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { agent: Agent }).agent;
}

async function openChat(token: string, peerUserId: string): Promise<ConversationSummary> {
  const res = await api(`${CHATS}/direct`, token, "POST", { peerUserId });
  expect(res.status).toBeLessThan(300);
  return ((await res.json()) as { conversation: ConversationSummary }).conversation;
}

async function messagesOf(token: string, conversationId: string): Promise<ChatMessage[]> {
  const res = await api(`${CHATS}/${conversationId}/messages`, token);
  return ((await res.json()) as { messages: ChatMessage[] }).messages.reverse();
}

async function say(token: string, conversationId: string, text: string): Promise<void> {
  const res = await api(`${CHATS}/${conversationId}/messages`, token, "POST", { text });
  expect(res.status).toBe(201);
  await runDurableObjectAlarm(env.CHAT_ROOMS.getByName(conversationId));
}

async function reminderTitles(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT title FROM reminders ORDER BY created_at, title"
  ).all<{ title: string }>();
  return results.map((row) => row.title);
}

function roomOf(conversationId: string): DurableObjectStub<ChatRoom> {
  return env.CHAT_ROOMS.getByName(conversationId) as unknown as DurableObjectStub<ChatRoom>;
}

type PendingRow = { after_seq: number; started_seq: number | null };

function pendingOf(conversationId: string): Promise<PendingRow | undefined> {
  return runInDurableObject(
    roomOf(conversationId),
    (_room, state) =>
      state.storage.sql
        .exec<PendingRow>("SELECT after_seq, started_seq FROM agent_pending")
        .toArray()[0]
  );
}

type ModelStep = {
  /** An HTTP error instead of an answer. */
  status?: number;
  content?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
};

type ModelRequest = {
  tools?: Array<{ function: { name: string } }>;
  tool_choice?: string;
  messages: Array<{ role: string; content: string; tool_call_id?: string }>;
};

describe("agent loop", () => {
  const realFetch = globalThis.fetch;
  let modelRequests: ModelRequest[];
  let script: ModelStep[];
  /** Runs once, while the model is "thinking". */
  let duringCall: (() => Promise<void>) | null;

  beforeEach(async () => {
    ipCounter = 0;
    modelRequests = [];
    script = [];
    duringCall = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      modelRequests.push(JSON.parse(String(init?.body)));
      const step = script.shift() ?? { content: "Done." };
      const hook = duringCall;
      duringCall = null;
      await hook?.();
      if (step.status) {
        return new Response("upstream error", { status: step.status });
      }
      return Response.json({
        model: "mock/free-model",
        choices: [
          {
            message: {
              content: step.content ?? "",
              tool_calls: step.toolCalls?.map((call, index) => ({
                id: `call_${modelRequests.length}_${index}`,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
          },
        ],
      });
    }) as typeof fetch;

    await env.DB.batch([
      env.DB.prepare("DELETE FROM reminders"),
      env.DB.prepare("DELETE FROM agent_notes"),
      env.DB.prepare("DELETE FROM conversations"),
      env.DB.prepare("DELETE FROM notifications"),
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function setUp() {
    const owner = await register("owner@example.com");
    expect((await api(`${USERS}/me/timezone`, owner.token, "PUT", { timezone: SAST })).status).toBe(
      200
    );
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    return { owner, agent, conversation };
  }

  const remind = (title: string) => ({ name: "create_reminder", args: { title, in_minutes: 60 } });
  const note = (title: string) => ({ name: "create_note", args: { title, content: "Text" } });
  const list = { name: "list_reminders", args: {} };

  const send = async (token: string, conversationId: string, text: string) => {
    const res = await api(`${CHATS}/${conversationId}/messages`, token, "POST", { text });
    expect(res.status).toBe(201);
    return ((await res.json()) as { message: ChatMessage }).message;
  };
  const turnsOf = (request: ModelRequest) =>
    request.messages
      .slice(1)
      .map((turn) => `${turn.role}: ${turn.content.replace(/^\[Sent [^\]]+\] /, "")}`);
  const lastReply = async (token: string, conversationId: string) =>
    (await messagesOf(token, conversationId)).at(-1)!.text;

  describe("messages sent while the agent is replying", () => {
    it("are answered next, after the reply they did not get", async () => {
      const { owner, conversation } = await setUp();
      script = [{ content: "reply one" }, { content: "reply two" }];
      duringCall = async () => {
        await send(owner.token, conversation.id, "second");
      };
      await say(owner.token, conversation.id, "first");
      await vi.waitFor(async () => {
        await runDurableObjectAlarm(roomOf(conversation.id));
        expect(await lastReply(owner.token, conversation.id)).toBe("reply two");
      });

      expect(modelRequests.map(turnsOf)).toEqual([
        ["user: first"],
        ["user: first", "assistant: reply one", "user: second"],
      ]);
      expect(await pendingOf(conversation.id)).toBeUndefined();
    });

    it("are not in the history of the reply being written", async () => {
      const { owner, conversation } = await setUp();
      await runInDurableObject(roomOf(conversation.id), async (room, state) => {
        const first = await room.sendMessage({ senderId: owner.id, text: "first" });
        await room.sendMessage({ senderId: owner.id, text: "second" });
        // As if "second" had arrived just after the run picked up what it answers.
        state.storage.sql.exec(
          "UPDATE agent_pending SET after_seq = ?",
          first.ok ? first.message.seq : 0
        );
        await room.alarm();
      });
      expect(turnsOf(modelRequests[0])).toEqual(["user: first"]);
    });

    it("still get a reply when another message is deleted", async () => {
      const { owner, conversation } = await setUp();
      await say(owner.token, conversation.id, "first");
      const [first] = await messagesOf(owner.token, conversation.id);
      await runInDurableObject(roomOf(conversation.id), async (room, state) => {
        const second = await room.sendMessage({ senderId: owner.id, text: "second" });
        const seq = second.ok ? second.message.seq : 0;
        // As if the reply to "first" had been stored after "second" arrived.
        state.storage.sql.exec("UPDATE messages SET seq = 100 WHERE answers_seq = ?", first.seq);
        await room.deleteMessage({ userId: owner.id, messageId: first.id });
        expect(
          state.storage.sql.exec("SELECT after_seq FROM agent_pending").toArray()
        ).toEqual([{ after_seq: seq }]);
      });
    });
  });

  it("apologises when something other than the model fails", async () => {
    const { owner, conversation } = await setUp();
    await env.DB.prepare("ALTER TABLE reminders RENAME TO reminders_away").run();
    try {
      await say(owner.token, conversation.id, "Hello?");
    } finally {
      await env.DB.prepare("ALTER TABLE reminders_away RENAME TO reminders").run();
    }

    expect(await lastReply(owner.token, conversation.id)).toContain("couldn't come up with a reply");
    const [run] = await roomOf(conversation.id).getRecentAgentRuns(1);
    expect(run.outcome).toBe("error");
    expect(run.replySeq).not.toBeNull();
    expect(await pendingOf(conversation.id)).toBeUndefined();
  });

  describe("a run cut off by a restart", () => {
    it("keeps the reply owed until it is stored", async () => {
      const { owner, conversation } = await setUp();
      let during: PendingRow | undefined;
      duringCall = async () => {
        during = await pendingOf(conversation.id);
      };
      await say(owner.token, conversation.id, "first");
      expect(during).toEqual({ after_seq: 1, started_seq: 1 });
      expect(await pendingOf(conversation.id)).toBeUndefined();
    });

    it("is not repeated: the owner is told, and newer messages are answered", async () => {
      const { owner, conversation } = await setUp();
      const stub = roomOf(conversation.id);
      await say(owner.token, conversation.id, "first");
      modelRequests = [];
      // What a restart leaves behind: a started run that no instance is writing.
      await runInDurableObject(stub, async (room, state) => {
        await room.sendMessage({ senderId: owner.id, text: "Remind me" });
        state.storage.sql.exec("UPDATE agent_pending SET started_seq = after_seq");
        await room.alarm();
      });

      expect(modelRequests).toHaveLength(0);
      expect(await lastReply(owner.token, conversation.id)).toContain("I was interrupted");
      const [run] = await stub.getRecentAgentRuns(1);
      expect(run).toMatchObject({ outcome: "error", error: "interrupted" });
      expect(await pendingOf(conversation.id)).toBeUndefined();

      script = [{ content: "Back again" }];
      await say(owner.token, conversation.id, "Are you there?");
      expect(await lastReply(owner.token, conversation.id)).toBe("Back again");
    });
  });

  it("confirms everything it saved when a later model call fails", async () => {
    const { owner, conversation } = await setUp();
    script = [{ toolCalls: [remind("Call mum")] }, { toolCalls: [note("Plan"), list] }, { status: 400 }];
    await say(owner.token, conversation.id, "Remind me to call mum and write a plan");

    const reply = await lastReply(owner.token, conversation.id);
    expect(reply).toContain('Saved reminder "Call mum"');
    expect(reply).toContain('Saved the note "Plan"');
    expect(reply).not.toContain("reminder(s)");
  });

  it("tells the model, and else the owner, which tool calls were not run", async () => {
    const { owner, conversation } = await setUp();
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => remind(`Task ${n}`));
    script = [{ toolCalls: seven }, { status: 400 }];
    await say(owner.token, conversation.id, "Seven reminders please");

    expect(await reminderTitles()).toHaveLength(5);
    const results = modelRequests[1].messages.filter((message) => message.role === "tool");
    expect(results).toHaveLength(7);
    expect(results.filter((result) => result.content.includes("Not run"))).toHaveLength(2);
    expect(await lastReply(owner.token, conversation.id)).toContain("I didn't get to 2 more things");
  });

  it("makes the last model call answer in text, and runs no tools from it", async () => {
    const { owner, conversation } = await setUp();
    script = [
      { toolCalls: [list] },
      { toolCalls: [list] },
      { content: "Here is your answer", toolCalls: [remind("Too late")] },
    ];
    await say(owner.token, conversation.id, "What is on my list?");

    expect(modelRequests.map((request) => request.tool_choice)).toEqual(["auto", "auto", "none"]);
    expect(await lastReply(owner.token, conversation.id)).toBe("Here is your answer");
    expect(await reminderTitles()).toEqual([]);
  });
});
