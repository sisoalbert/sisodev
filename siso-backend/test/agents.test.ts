import { SELF, env, listDurableObjectIds, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRoom } from "../src/durable-objects/chat-room.ts";
import type { Agent } from "../src/lib/agents.ts";
import { AGENT_MODEL_TIERS, AGENT_MODELS, DEFAULT_AGENT_MODEL } from "../src/lib/agent-models.ts";
import type { ChatMessage, ConversationSummary, PeerUser } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";

const AUTH = "http://localhost/api/v1/auth";
const AGENTS = "http://localhost/api/v1/agents";
const USERS = "http://localhost/api/v1/users";
const CHATS = "http://localhost/api/v1/chats";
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

const AGENT_INPUT = {
  name: "Research Assistant",
  handle: "research_bot",
  description: "Summarizes articles",
  instructions: "Always answer in one sentence.",
  color: "purple",
  eyes: 3,
};

async function createAgent(token: string, overrides: Record<string, unknown> = {}): Promise<Agent> {
  const res = await api(AGENTS, token, "POST", { ...AGENT_INPUT, ...overrides });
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
  expect(res.status).toBe(200);
  return ((await res.json()) as { messages: ChatMessage[] }).messages.reverse();
}

function roomOf(conversationId: string): DurableObjectStub<ChatRoom> {
  return env.CHAT_ROOMS.getByName(conversationId) as unknown as DurableObjectStub<ChatRoom>;
}

/** Runs the room's alarm, which is where the agent's reply is written. */
async function runRoomAlarm(conversationId: string): Promise<void> {
  const stub = env.CHAT_ROOMS.getByName(conversationId);
  await runDurableObjectAlarm(stub);
}

describe("agents", () => {
  const realFetch = globalThis.fetch;
  let modelRequests: Array<{ model: string; messages: Array<{ role: string; content: string }> }>;
  let modelReply: { status: number; content: string };

  beforeEach(async () => {
    ipCounter = 0;
    modelRequests = [];
    modelReply = { status: 200, content: "Hello from the agent" };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      modelRequests.push(JSON.parse(String(init?.body)));
      if (modelReply.status !== 200) {
        return new Response("upstream error", { status: modelReply.status });
      }
      return Response.json({
        model: "mock/free-model",
        choices: [{ message: { content: modelReply.content } }],
      });
    }) as typeof fetch;

    await env.DB.batch([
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

  it("requires authentication", async () => {
    expect((await SELF.fetch(AGENTS)).status).toBe(401);
    const created = await SELF.fetch(AGENTS, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(AGENT_INPUT),
    });
    expect(created.status).toBe(401);
  });

  it("creates an agent that gets its own username and lists it for the owner only", async () => {
    const owner = await register("owner@example.com");
    const other = await register("other@example.com");

    const agent = await createAgent(owner.token, { handle: "@Research_Bot" });
    expect(agent).toMatchObject({
      name: "Research Assistant",
      handle: "research_bot",
      description: "Summarizes articles",
      color: "purple",
      eyes: 3,
    });

    const ownerList = (await (await api(AGENTS, owner.token)).json()) as { agents: Agent[] };
    expect(ownerList.agents.map((a) => a.userId)).toEqual([agent.userId]);
    // Instructions are the owner's private prompt and are never sent back.
    expect(JSON.stringify(ownerList)).not.toContain("one sentence");

    const otherList = (await (await api(AGENTS, other.token)).json()) as { agents: Agent[] };
    expect(otherList.agents).toEqual([]);

    const row = await env.DB.prepare("SELECT is_agent, password_hash FROM users WHERE id = ?1")
      .bind(agent.userId)
      .first<{ is_agent: number; password_hash: string }>();
    expect(row).toEqual({ is_agent: 1, password_hash: "agent_only" });
  });

  it("validates the input and rejects a taken handle", async () => {
    const owner = await register("owner@example.com");
    const other = await register("other@example.com");

    const bad = async (overrides: Record<string, unknown>) =>
      (await api(AGENTS, owner.token, "POST", { ...AGENT_INPUT, ...overrides })).status;
    expect(await bad({ name: "  " })).toBe(400);
    expect(await bad({ handle: "ab" })).toBe(400);
    expect(await bad({ handle: "has space" })).toBe(400);
    expect(await bad({ handle: "admin" })).toBe(400);
    expect(await bad({ color: "pink" })).toBe(400);
    expect(await bad({ eyes: 13 })).toBe(400);
    expect(await bad({ eyes: -1 })).toBe(400);
    expect(await bad({ eyes: 1.5 })).toBe(400);
    expect(await bad({ instructions: "x".repeat(2001) })).toBe(400);

    await createAgent(owner.token);
    const taken = await api(AGENTS, other.token, "POST", AGENT_INPUT);
    expect(taken.status).toBe(409);
    const takenByUser = await api(AGENTS, other.token, "POST", {
      ...AGENT_INPUT,
      handle: (await env.DB.prepare("SELECT username FROM users WHERE email = 'owner@example.com'").first<{ username: string }>())!.username,
    });
    expect(takenByUser.status).toBe(409);
  });

  it("offers a fixed list of models to signed-in users", async () => {
    expect((await SELF.fetch(`${AGENTS}/models`)).status).toBe(401);
    const owner = await register("owner@example.com");
    const res = await api(`${AGENTS}/models`, owner.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      tiers: AGENT_MODEL_TIERS,
      models: AGENT_MODELS,
      defaultModel: DEFAULT_AGENT_MODEL,
    });
    expect(AGENT_MODELS[0].id).toBe(DEFAULT_AGENT_MODEL);
  });

  it("uses the default model unless another one from the list is picked", async () => {
    const owner = await register("owner@example.com");
    // App versions from before the picker send no model.
    expect((await createAgent(owner.token)).model).toBe(DEFAULT_AGENT_MODEL);
    const picked = await createAgent(owner.token, { handle: "neon_bot", model: "google/gemini-4-neon" });
    expect(picked.model).toBe("google/gemini-4-neon");
    for (const model of ["some/other-model", "", 5]) {
      const res = await api(AGENTS, owner.token, "POST", { ...AGENT_INPUT, handle: "bad_bot", model });
      expect(res.status).toBe(400);
    }
  });

  it("gives agents that existed before the migration the default model", async () => {
    const owner = await register("owner@example.com");
    const { userId } = await createAgent(owner.token);
    await env.DB.prepare("DELETE FROM agents").run();
    await env.DB.prepare(
      `INSERT INTO agents (user_id, owner_id, name, color, eyes, created_at, updated_at)
       VALUES (?1, ?2, 'Old', 'blue', 1, '2026-01-01', '2026-01-01')`
    )
      .bind(userId, owner.id)
      .run();
    const list = (await (await api(AGENTS, owner.token)).json()) as { agents: Agent[] };
    expect(list.agents[0].model).toBe(DEFAULT_AGENT_MODEL);
  });

  it("lets only the owner switch the model, and replies with it from then on", async () => {
    const owner = await register("owner@example.com");
    const other = await register("other@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    const url = `${AGENTS}/${agent.userId}/model`;
    const ask = async () => {
      await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Hi" });
      await runRoomAlarm(conversation.id);
      return modelRequests.at(-1)?.model;
    };
    expect(await ask()).toBe(DEFAULT_AGENT_MODEL);

    const model = "anthropic/claude-opus-5.6";
    expect((await api(url, other.token, "PUT", { model })).status).toBe(404);
    expect((await api(url, owner.token, "PUT", { model: "some/other-model" })).status).toBe(400);
    expect(await ask()).toBe(DEFAULT_AGENT_MODEL);

    const changed = await api(url, owner.token, "PUT", { model });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ model });
    expect(await ask()).toBe(model);

    // The free router is a choice like any other.
    expect((await api(url, owner.token, "PUT", { model: "openrouter/free" })).status).toBe(200);
    expect(await ask()).toBe("openrouter/free");

    // A model that has left the list falls back to the default instead of breaking the agent.
    await env.DB.prepare("UPDATE agents SET model = 'retired/model'").run();
    expect(await ask()).toBe(DEFAULT_AGENT_MODEL);
  });

  it("caps how many agents one account can own", async () => {
    const owner = await register("owner@example.com");
    for (let index = 0; index < 10; index += 1) {
      await createAgent(owner.token, { handle: `agent_${index}` });
    }
    const res = await api(AGENTS, owner.token, "POST", { ...AGENT_INPUT, handle: "agent_x" });
    expect(res.status).toBe(409);
  });

  it("keeps agents out of user search and out of other people's chats", async () => {
    const owner = await register("owner@example.com");
    const other = await register("other@example.com");
    const agent = await createAgent(owner.token);

    for (const query of ["research", "@research_bot", agent.handle]) {
      const res = await api(`${USERS}/search?q=${encodeURIComponent(query)}`, other.token);
      expect(((await res.json()) as { users: PeerUser[] }).users).toEqual([]);
    }
    const byEmail = await api(
      `${USERS}/search?q=${encodeURIComponent(`agent-${agent.userId}@agents.invalid`)}`,
      other.token
    );
    expect(((await byEmail.json()) as { users: PeerUser[] }).users).toEqual([]);

    const stranger = await api(`${CHATS}/direct`, other.token, "POST", { peerUserId: agent.userId });
    expect(stranger.status).toBe(404);
  });

  it("cannot be signed in to", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const res = await SELF.fetch(`${AUTH}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer" },
      body: JSON.stringify({ email: `agent-${agent.userId}@agents.invalid`, password: "agent_only" }),
    });
    expect(res.status).toBe(401);
  });

  it("shows the agent's avatar details on the owner's conversation", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    expect(conversation.peer).toMatchObject({
      id: agent.userId,
      username: "research_bot",
      agent: { name: "Research Assistant", color: "purple", eyes: 3 },
    });

    const list = (await (await api(CHATS, owner.token)).json()) as {
      conversations: ConversationSummary[];
    };
    expect(list.conversations[0]?.peer.agent?.eyes).toBe(3);
  });

  it("replies to a message with the model, using the persona and the chat history", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);

    const sent = await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", {
      text: "What is a frog?",
    });
    expect(sent.status).toBe(201);
    // The reply is written by the room's alarm, never inside the user's own request.
    expect(modelRequests).toHaveLength(0);

    await runRoomAlarm(conversation.id);

    expect(modelRequests).toHaveLength(1);
    const [system, ...turns] = modelRequests[0].messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("Research Assistant");
    expect(system.content).toContain("Summarizes articles");
    expect(system.content).toContain("Always answer in one sentence.");
    // Owner messages carry the time they were sent, so an old "today" is not taken as today.
    const stamped = (text: string) => expect.stringMatching(new RegExp(`^\\[Sent [^\\]]+\\] ${text}$`));
    expect(turns).toEqual([{ role: "user", content: stamped("What is a frog\\?") }]);

    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages.map((m) => [m.senderId, m.text])).toEqual([
      [owner.id, "What is a frog?"],
      [agent.userId, "Hello from the agent"],
    ]);

    // The agent read the message, and the owner's inbox row shows the reply as unread.
    const after = (await (await api(`${CHATS}/${conversation.id}`, owner.token)).json()) as {
      conversation: ConversationSummary;
    };
    expect(after.conversation.peerReadSeq).toBeGreaterThanOrEqual(messages[0].seq);
    expect(after.conversation.unreadCount).toBe(1);
    expect(after.conversation.lastMessage?.text).toBe("Hello from the agent");

    // A follow-up carries the whole conversation, with the agent's turns as the assistant.
    await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Thanks!" });
    await runRoomAlarm(conversation.id);
    expect(modelRequests[1].messages.slice(1)).toEqual([
      { role: "user", content: stamped("What is a frog\\?") },
      { role: "assistant", content: "Hello from the agent" },
      { role: "user", content: stamped("Thanks!") },
    ]);
  });

  it("answers several quick messages with a single reply", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);

    for (const text of ["one", "two", "three"]) {
      await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text });
    }
    await runRoomAlarm(conversation.id);

    expect(modelRequests).toHaveLength(1);
    expect(modelRequests[0].messages.slice(1).map((turn) => turn.content.replace(/^\[Sent [^\]]+\] /, ""))).toEqual([
      "one",
      "two",
      "three",
    ]);
    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages.filter((m) => m.senderId === agent.userId)).toHaveLength(1);
  });

  it("apologises instead of staying silent when the model fails", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    modelReply = { status: 500, content: "" };

    await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Hi" });
    await runRoomAlarm(conversation.id);

    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages).toHaveLength(2);
    expect(messages[1].senderId).toBe(agent.userId);
    expect(messages[1].text).toContain("couldn't come up with a reply");
  });

  it("does not notify or open an inbox for the agent", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    await api(`${CHATS}/${conversation.id}/messages`, owner.token, "POST", { text: "Hi" });
    await runRoomAlarm(conversation.id);

    const forAgent = await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?1")
      .bind(agent.userId)
      .first<{ n: number }>();
    expect(forAgent?.n).toBe(0);
    const inboxIds = await listDurableObjectIds(env.USER_INBOXES);
    expect(inboxIds.map((id) => id.toString())).not.toContain(
      env.USER_INBOXES.idFromName(agent.userId).toString()
    );
  });

  it("lets the owner delete the agent's messages, from its history and traces too", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    const url = `${CHATS}/${conversation.id}/messages`;
    await api(url, owner.token, "POST", { text: "Hi" });
    modelReply = { status: 200, content: "A secret reply" };
    await runRoomAlarm(conversation.id);
    const stub = roomOf(conversation.id);
    expect((await stub.getRecentAgentRuns(1))[0].stepsJson).toContain("A secret reply");

    const [, reply] = await messagesOf(owner.token, conversation.id);
    expect((await api(`${url}/${reply.id}`, owner.token, "DELETE")).status).toBe(204);

    expect((await messagesOf(owner.token, conversation.id)).map((m) => m.text)).toEqual(["Hi"]);
    const [run] = await stub.getRecentAgentRuns(1);
    expect(run.stepsJson).toContain('"kind":"model"');
    expect(run.stepsJson).not.toContain("A secret reply");

    await api(url, owner.token, "POST", { text: "Again" });
    await runRoomAlarm(conversation.id);
    expect(JSON.stringify(modelRequests[1].messages)).not.toContain("A secret reply");
  });

  it("puts 👀 on every message it has read, and keeps them", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    const url = `${CHATS}/${conversation.id}/messages`;
    const seen = [{ emoji: "👀", userIds: [agent.userId] }];

    await api(url, owner.token, "POST", { text: "one" });
    await api(url, owner.token, "POST", { text: "two" });
    expect((await messagesOf(owner.token, conversation.id)).map((m) => m.reactions)).toEqual([[], []]);
    await runRoomAlarm(conversation.id);
    expect((await messagesOf(owner.token, conversation.id)).map((m) => m.reactions)).toEqual([
      seen,
      seen,
      [],
    ]);

    await api(url, owner.token, "POST", { text: "three" });
    await runRoomAlarm(conversation.id);
    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages.map((m) => m.reactions)).toEqual([seen, seen, [], seen, []]);
  });

  it("gives no 👀 at the AI limit until a later reply reads the message", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    const url = `${CHATS}/${conversation.id}/messages`;
    const setLimit = (cents: number | null) =>
      env.DB.prepare("UPDATE users SET ai_limit_cents = ?2 WHERE id = ?1").bind(owner.id, cents).run();

    await setLimit(0);
    await api(url, owner.token, "POST", { text: "one" });
    await runRoomAlarm(conversation.id);
    expect(modelRequests).toHaveLength(0);
    expect((await messagesOf(owner.token, conversation.id))[0].reactions).toEqual([]);

    await setLimit(null);
    await api(url, owner.token, "POST", { text: "two" });
    await runRoomAlarm(conversation.id);
    const mine = (await messagesOf(owner.token, conversation.id)).filter((m) => m.senderId === owner.id);
    expect(mine.map((m) => m.reactions.length)).toEqual([1, 1]);
  });

  it("does not answer a message deleted before the agent got to it", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);
    const url = `${CHATS}/${conversation.id}/messages`;
    const stub = roomOf(conversation.id);
    const sent = await api(url, owner.token, "POST", { text: "Never mind" });
    const { message } = (await sent.json()) as { message: ChatMessage };

    expect((await stub.deleteMessage({ userId: owner.id, messageId: message.id })).ok).toBe(true);
    await runRoomAlarm(conversation.id);

    expect(modelRequests).toHaveLength(0);
    expect(await messagesOf(owner.token, conversation.id)).toEqual([]);
  });

  it("deletes an agent together with its chats", async () => {
    const owner = await register("owner@example.com");
    const other = await register("other@example.com");
    const agent = await createAgent(owner.token);
    const conversation = await openChat(owner.token, agent.userId);

    expect((await api(`${AGENTS}/${agent.userId}`, other.token, "DELETE")).status).toBe(404);
    expect((await api(`${AGENTS}/${agent.userId}`, owner.token, "DELETE")).status).toBe(204);

    expect(((await (await api(AGENTS, owner.token)).json()) as { agents: Agent[] }).agents).toEqual([]);
    expect((await api(`${CHATS}/${conversation.id}`, owner.token)).status).toBe(404);
    expect(
      await env.DB.prepare("SELECT 1 FROM users WHERE id = ?1").bind(agent.userId).first()
    ).toBeNull();
    // The handle is free again.
    await createAgent(owner.token);
  });

  it("deletes the agents when their owner deletes the account", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner.token);
    await openChat(owner.token, agent.userId);

    const res = await api(`${AUTH}/me`, owner.token, "DELETE", { password: PASSWORD });
    expect(res.status).toBe(204);

    expect(await env.DB.prepare("SELECT 1 FROM agents").first()).toBeNull();
    expect(
      await env.DB.prepare("SELECT 1 FROM users WHERE id = ?1").bind(agent.userId).first()
    ).toBeNull();
  });
});
