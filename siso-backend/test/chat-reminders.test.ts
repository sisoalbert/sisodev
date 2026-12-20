import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Agent } from "../src/lib/agents.ts";
import type { ChatMessage, ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";
import { nextOccurrence, runDueReminders } from "../src/lib/reminders.ts";
import { addLocalDays, formatLocal, zonedTimeToUtc } from "../src/lib/timezones.ts";

const AUTH = "http://localhost/api/v1/auth";
const AGENTS = "http://localhost/api/v1/agents";
const USERS = "http://localhost/api/v1/users";
const CHATS = "http://localhost/api/v1/chats";
const REMINDERS = "http://localhost/api/v1/reminders";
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

type ReminderDbRow = {
  id: string;
  user_id: string;
  title: string;
  remind_at: string;
  repeat: string;
  status: string;
  delivery: string;
  conversation_id: string | null;
  agent_user_id: string | null;
  timezone: string;
};

async function reminderRows(): Promise<ReminderDbRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, user_id, title, remind_at, repeat, status, delivery, conversation_id, agent_user_id, timezone FROM reminders ORDER BY created_at"
  ).all<ReminderDbRow>();
  return results;
}

type ModelStep = {
  content?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
};

type ModelRequest = {
  tools?: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content: string; tool_call_id?: string }>;
};

describe("chat reminders", () => {
  const realFetch = globalThis.fetch;
  let modelRequests: ModelRequest[];
  let script: ModelStep[];

  beforeEach(async () => {
    ipCounter = 0;
    modelRequests = [];
    script = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      modelRequests.push(JSON.parse(String(init?.body)));
      const step = script.shift() ?? { content: "Done." };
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

  it("saves and validates the user's time zone", async () => {
    const owner = await register("owner@example.com");
    const bad = await api(`${USERS}/me/timezone`, owner.token, "PUT", { timezone: "Mars/Olympus" });
    expect(bad.status).toBe(400);
    const good = await api(`${USERS}/me/timezone`, owner.token, "PUT", { timezone: SAST });
    expect(good.status).toBe(200);
    const row = await env.DB.prepare("SELECT timezone FROM users WHERE id = ?1")
      .bind(owner.id)
      .first<{ timezone: string }>();
    expect(row?.timezone).toBe(SAST);
  });

  it("creates a reminder through a tool call and confirms what was saved", async () => {
    const { owner, agent, conversation } = await setUp();
    script = [
      {
        toolCalls: [
          {
            name: "create_reminder",
            args: { title: "Read a book", time: "15:00", repeat: "daily" },
          },
        ],
      },
      { content: "Done! I'll remind you to read a book every day at 15:00." },
    ];

    await say(owner.token, conversation.id, "Remind me to read a book at 3pm SAST everyday");

    // First call offers the tools and tells the model the owner's local time and zone.
    expect(modelRequests).toHaveLength(2);
    expect(modelRequests[0].tools?.map((tool) => tool.function.name)).toEqual([
      "create_reminder",
      "list_reminders",
      "update_reminder",
      "cancel_reminder",
      "add_memory",
      "remove_memory",
    ]);
    expect(modelRequests[0].messages[0].content).toContain(`time zone ${SAST}`);

    const [row] = await reminderRows();
    expect(row).toMatchObject({
      user_id: owner.id,
      title: "Read a book",
      repeat: "daily",
      status: "scheduled",
      delivery: "chat",
      conversation_id: conversation.id,
      agent_user_id: agent.userId,
      timezone: SAST,
    });
    // 15:00 SAST is 13:00 UTC, within the next 24 hours.
    expect(row.remind_at).toMatch(/T13:00:00\.000Z$/);
    const lead = Date.parse(row.remind_at) - Date.now();
    expect(lead).toBeGreaterThan(0);
    expect(lead).toBeLessThanOrEqual(24 * 60 * 60 * 1000);

    // The second call sees the server's confirmation as the tool result.
    const toolMessage = modelRequests[1].messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toContain("Saved reminder");
    expect(toolMessage?.content).toContain("15:00");

    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages.at(-1)).toMatchObject({
      senderId: agent.userId,
      text: "Done! I'll remind you to read a book every day at 15:00.",
    });
  });

  it("posts the reminder into the chat when it is due and schedules the next day", async () => {
    const { owner, agent, conversation } = await setUp();
    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Read a book", time: "15:00", repeat: "daily" } }] },
      { content: "Saved." },
    ];
    await say(owner.token, conversation.id, "Remind me to read at 3pm every day");
    const [before] = await reminderRows();

    const result = await runDueReminders(env, new Date(Date.parse(before.remind_at) + 1000));
    expect(result).toMatchObject({ due: 1, posted: 1, sent: 0, failed: 0 });

    const messages = await messagesOf(owner.token, conversation.id);
    expect(messages.at(-1)).toMatchObject({
      senderId: agent.userId,
      text: "⏰ Reminder: Read a book",
    });

    const [after] = await reminderRows();
    expect(after.status).toBe("scheduled");
    expect(Date.parse(after.remind_at) - Date.parse(before.remind_at)).toBe(24 * 60 * 60 * 1000);

    // The chat room notifies the owner like any agent message; the cron adds no reminder entry.
    const { results: notes } = await env.DB.prepare(
      "SELECT type, url FROM notifications WHERE user_id = ?1"
    )
      .bind(owner.id)
      .all<{ type: string; url: string }>();
    expect(notes.map((note) => note.type)).not.toContain("reminder");
    expect(notes.some((note) => note.type === "chat" && note.url === `/chat/${conversation.id}`)).toBe(
      true
    );
  });

  it("lists, moves and cancels reminders only within the agent's own chat", async () => {
    const { owner, conversation } = await setUp();
    // An email reminder from the Automations tab is not the agent's to touch.
    await env.DB.prepare(
      `INSERT INTO reminders (id, user_id, title, remind_at, created_at, updated_at)
       VALUES ('email-one', ?1, 'Pay rent', ?2, ?2, ?2)`
    )
      .bind(owner.id, new Date(Date.now() + 3_600_000).toISOString())
      .run();

    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Stretch", in_minutes: 30 } }] },
      { content: "Saved." },
    ];
    await say(owner.token, conversation.id, "Remind me to stretch in 30 minutes");
    const chatReminder = (await reminderRows()).find((row) => row.delivery === "chat")!;
    expect(Date.parse(chatReminder.remind_at) - Date.now()).toBeGreaterThan(29 * 60_000);

    script = [
      {
        toolCalls: [
          { name: "list_reminders", args: {} },
          { name: "cancel_reminder", args: { id: "email-one" } },
          { name: "update_reminder", args: { id: chatReminder.id, date: "2027-01-05", time: "07:30" } },
        ],
      },
      { content: "Moved it." },
    ];
    await say(owner.token, conversation.id, "Move stretching to 5 Jan at 7:30 and cancel rent");

    const tools = modelRequests
      .at(-1)!
      .messages.filter((message) => message.role === "tool")
      .map((message) => JSON.parse(message.content) as Record<string, unknown>);
    expect((tools[0].reminders as Array<{ id: string }>).map((r) => r.id)).toEqual([chatReminder.id]);
    expect(tools[1]).toMatchObject({ ok: false });
    expect(tools[2]).toMatchObject({ ok: true });

    const rows = await reminderRows();
    expect(rows.find((row) => row.id === "email-one")).toBeDefined();
    // 07:30 SAST on 5 Jan 2027 is 05:30 UTC.
    expect(rows.find((row) => row.id === chatReminder.id)?.remind_at).toBe(
      "2027-01-05T05:30:00.000Z"
    );

    script = [
      { toolCalls: [{ name: "cancel_reminder", args: { id: chatReminder.id } }] },
      { content: "Cancelled." },
    ];
    await say(owner.token, conversation.id, "Cancel stretching");
    expect((await reminderRows()).map((row) => row.id)).toEqual(["email-one"]);
  });

  it("shows chat reminders in the Automations list with their agent", async () => {
    const { owner, conversation } = await setUp();
    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Read", time: "15:00" } }] },
      { content: "Saved." },
    ];
    await say(owner.token, conversation.id, "Remind me to read at 3pm");

    const res = await api(REMINDERS, owner.token);
    const body = (await res.json()) as {
      reminders: Array<{ delivery: string; timezone: string; agent: { name: string } | null }>;
    };
    expect(body.reminders).toHaveLength(1);
    expect(body.reminders[0]).toMatchObject({
      delivery: "chat",
      timezone: SAST,
      agent: { name: "Reading Coach", color: "green", eyes: 1 },
    });
  });

  it("stops after three model calls and reports what the tools did", async () => {
    const { owner, agent, conversation } = await setUp();
    const create = { name: "create_reminder", args: { title: "Water plants", time: "08:00" } };
    script = [{ toolCalls: [create] }, { toolCalls: [create] }, { toolCalls: [create] }, { content: "never used" }];

    await say(owner.token, conversation.id, "Remind me to water plants at 8");

    expect(modelRequests).toHaveLength(3);
    const reply = (await messagesOf(owner.token, conversation.id)).at(-1)!;
    expect(reply.senderId).toBe(agent.userId);
    expect(reply.text).toContain('Saved reminder "Water plants"');
  });

  it("rejects bad tool arguments without saving anything", async () => {
    const { owner, conversation } = await setUp();
    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Nap", time: "25:00" } }] },
      { content: "Which time did you mean?" },
    ];
    await say(owner.token, conversation.id, "Remind me to nap at 25");
    expect(await reminderRows()).toEqual([]);
    const tool = modelRequests[1].messages.find((message) => message.role === "tool");
    expect(JSON.parse(tool!.content)).toMatchObject({ ok: false });
  });

  it("removes an agent's reminders when the agent is deleted", async () => {
    const { owner, agent, conversation } = await setUp();
    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Read", time: "15:00" } }] },
      { content: "Saved." },
    ];
    await say(owner.token, conversation.id, "Remind me to read at 3pm");
    expect(await reminderRows()).toHaveLength(1);

    expect((await api(`${AGENTS}/${agent.userId}`, owner.token, "DELETE")).status).toBe(204);
    expect(await reminderRows()).toEqual([]);
  });
});

describe("time zone maths", () => {
  it("keeps a daily reminder at the same local time across a DST change", () => {
    // 15:00 in New York on 7 Mar 2026 (EST, UTC-5); clocks move forward on 8 Mar.
    const start = "2026-03-07T20:00:00.000Z";
    const next = nextOccurrence(start, "daily", new Date(start), "America/New_York");
    expect(next).toBe("2026-03-08T19:00:00.000Z"); // 15:00 EDT (UTC-4)
    // UTC repeats are a plain 24 h step, as before.
    expect(nextOccurrence(start, "daily", new Date(start))).toBe("2026-03-08T20:00:00.000Z");
  });

  it("skips missed occurrences after downtime", () => {
    const start = "2026-01-01T13:00:00.000Z";
    expect(nextOccurrence(start, "daily", new Date("2026-01-05T14:00:00.000Z"), SAST)).toBe(
      "2026-01-06T13:00:00.000Z"
    );
    expect(nextOccurrence(start, "weekly", new Date("2026-01-20T00:00:00.000Z"), SAST)).toBe(
      "2026-01-22T13:00:00.000Z"
    );
  });

  it("converts local wall-clock times to UTC", () => {
    expect(
      new Date(zonedTimeToUtc({ year: 2026, month: 12, day: 19, hour: 15, minute: 0 }, SAST)).toISOString()
    ).toBe("2026-12-19T13:00:00.000Z");
    // Day overflow rolls into the next month.
    expect(
      new Date(zonedTimeToUtc({ year: 2026, month: 1, day: 32, hour: 0, minute: 0 }, "UTC")).toISOString()
    ).toBe("2026-02-01T00:00:00.000Z");
    expect(addLocalDays(Date.parse("2026-12-19T13:00:00.000Z"), 1, SAST)).toBe(
      Date.parse("2026-12-20T13:00:00.000Z")
    );
    expect(formatLocal(Date.parse("2026-12-19T13:00:00.000Z"), SAST)).toContain("15:00");
  });
});
