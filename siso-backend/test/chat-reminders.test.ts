import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgentTool } from "../src/lib/agent-tools.ts";
import { type Agent, stripMessageStamp } from "../src/lib/agents.ts";
import type { ChatMessage, ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";
import { describeFollowUp, nextFollowUp } from "../src/lib/reminder-outcomes.ts";
import { nextOccurrence, runDueReminders, runReminderFollowUps } from "../src/lib/reminders.ts";
import { addLocalDays, describeCalendar, formatLocal, zonedTimeToUtc } from "../src/lib/timezones.ts";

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
      "complete_reminder",
      "snooze_reminder",
      "add_memory",
      "remove_memory",
      "create_note",
      "read_note",
      "update_note",
      "delete_note",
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

  it("links the reminders a reply saved, and not cancelled ones", async () => {
    const { owner, conversation } = await setUp();
    script = [
      { toolCalls: [{ name: "create_reminder", args: { title: "Read a book", time: "15:00" } }] },
      { content: "Saved." },
    ];
    await say(owner.token, conversation.id, "Remind me to read at 3pm");
    const [{ id }] = await reminderRows();
    const newest = async () => (await messagesOf(owner.token, conversation.id)).at(-1)!;
    expect((await newest()).links).toEqual([{ type: "reminder", id, title: "Read a book" }]);

    script = [
      { toolCalls: [{ name: "update_reminder", args: { id, title: "Read two books" } }] },
      { content: "Changed." },
    ];
    await say(owner.token, conversation.id, "Make it two books");
    expect((await newest()).links).toEqual([{ type: "reminder", id, title: "Read two books" }]);

    script = [
      { toolCalls: [{ name: "update_reminder", args: { id, title: "Read" } }] },
      { toolCalls: [{ name: "cancel_reminder", args: { id } }] },
      { content: "Cancelled." },
    ];
    await say(owner.token, conversation.id, "Actually, cancel it");
    expect(await newest()).not.toHaveProperty("links");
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
      text: expect.stringMatching(/^⏰ Reminder: Read a book\n\nTap 👍 .*I'll ask again at 16:01\.$/),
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

  describe("done or not", () => {
    // 15:00 in Johannesburg, far enough ahead that nothing else is due.
    const SENT = new Date("2030-01-10T13:00:00.000Z");
    const at = (iso: string) => new Date(iso);

    type OutcomeDbRow = {
      status: string;
      outcome: string | null;
      follow_up_at: string | null;
      follow_ups: number;
      done_count: number;
      missed_count: number;
      remind_at: string;
    };
    const stored = async () =>
      (await env.DB.prepare("SELECT * FROM reminders WHERE id = 'r1'").first<OutcomeDbRow>())!;

    /** A chat reminder that has just been posted. */
    async function sendReminder(repeat = "none") {
      const base = await setUp();
      const { owner, agent, conversation } = base;
      await env.DB.prepare(
        `INSERT INTO reminders (id, user_id, title, remind_at, repeat, created_at, updated_at,
                                delivery, conversation_id, agent_user_id, timezone)
         VALUES ('r1', ?1, 'Buy milk', ?2, ?3, ?2, ?2, 'chat', ?4, ?5, ?6)`
      )
        .bind(owner.id, SENT.toISOString(), repeat, conversation.id, agent.userId, SAST)
        .run();
      expect(await runDueReminders(env, SENT)).toMatchObject({ posted: 1 });
      const messages = () => messagesOf(owner.token, conversation.id);
      const react = async (messageId: string, emoji: string, active = true) => {
        const res = await api(
          `${CHATS}/${conversation.id}/messages/${messageId}/reactions`,
          owner.token,
          "PUT",
          { emoji, active }
        );
        expect(res.status).toBe(200);
      };
      return { ...base, messages, react, post: (await messages()).at(-1)! };
    }

    it("offers 👍 and 👎, and 👍 marks it done until it is taken back", async () => {
      const { owner, agent, messages, react, post } = await sendReminder();
      expect(post.links).toEqual([{ type: "reminder", id: "r1", title: "Buy milk" }]);
      expect(post.reactions).toEqual([
        { emoji: "👍", userIds: [agent.userId] },
        { emoji: "👎", userIds: [agent.userId] },
      ]);
      expect(await stored()).toMatchObject({
        status: "sent",
        outcome: "waiting",
        follow_up_at: "2030-01-10T14:00:00.000Z",
      });

      await react(post.id, "👍🏽");
      expect(await stored()).toMatchObject({ outcome: "done", follow_up_at: null });
      expect(await runReminderFollowUps(env, at("2030-01-10T14:00:00.000Z"))).toMatchObject({ due: 0 });

      await react(post.id, "👍🏽", false);
      expect((await stored()).outcome).toBe("waiting");
      expect((await stored()).follow_up_at).not.toBeNull();
      // Other emojis mean nothing.
      await react(post.id, "🎉");
      expect((await stored()).outcome).toBe("waiting");
      expect(await messages()).toHaveLength(1);
      expect(owner.id).not.toBe(agent.userId);
    });

    it("answers 👎 once with the next time, and 👍 and 👎 replace each other", async () => {
      const { owner, agent, messages, react, post } = await sendReminder();
      const mine = async () =>
        (await messages())
          .find((message) => message.id === post.id)!
          .reactions.filter((item) => item.userIds.includes(owner.id))
          .map((item) => item.emoji);

      await react(post.id, "👎");
      const row = await stored();
      expect(row.outcome).toBe("waiting");
      expect(Date.parse(row.follow_up_at!)).toBeGreaterThan(Date.now());
      const reply = (await messages()).at(-1)!;
      expect(reply.senderId).toBe(agent.userId);
      expect(reply.links).toEqual([{ type: "reminder", id: "r1", title: "Buy milk" }]);
      expect(reply.text).toContain(
        `I'll remind you again ${describeFollowUp(row.follow_up_at!, new Date(), SAST)}`
      );

      await react(post.id, "👍");
      expect(await mine()).toEqual(["👍"]);
      expect((await stored()).outcome).toBe("done");
      await react(post.id, "👎");
      expect(await mine()).toEqual(["👎"]);
      expect((await stored()).outcome).toBe("waiting");
      expect(await messages()).toHaveLength(2);
      expect(modelRequests).toHaveLength(0);
    });

    it("asks three more times, then counts it as not done", async () => {
      const { messages, react } = await sendReminder();
      for (const [run, next] of [
        ["2030-01-10T14:00:00.000Z", "at 17:00"],
        ["2030-01-10T15:00:00.000Z", "at 18:00"],
        ["2030-01-10T16:00:00.000Z", null],
      ] as const) {
        expect(await runReminderFollowUps(env, at(run))).toMatchObject({ asked: 1, missed: 0 });
        // Overlapping runs do not ask twice.
        expect(await runReminderFollowUps(env, at(run))).toMatchObject({ due: 0 });
        const text = (await messages()).at(-1)!.text;
        expect(text).toContain("Buy milk");
        expect(text).toContain(next ? `I'll ask again ${next}.` : "This is the last time I'll ask.");
      }
      expect(await runReminderFollowUps(env, at("2030-01-10T17:00:00.000Z"))).toMatchObject({
        asked: 0,
        missed: 1,
      });
      expect(await stored()).toMatchObject({ outcome: "missed", follow_up_at: null });
      const all = await messages();
      expect(all).toHaveLength(4);

      // A late 👍 on any of the messages still counts.
      await react(all[1].id, "👍");
      expect((await stored()).outcome).toBe("done");
    });

    it("tracks each time of a repeating reminder on its own", async () => {
      const { messages, react, post } = await sendReminder("daily");
      await react(post.id, "👍");
      expect(await stored()).toMatchObject({ status: "scheduled", outcome: "done" });

      const nextDay = at("2030-01-11T13:00:00.000Z");
      await runDueReminders(env, nextDay);
      expect(await stored()).toMatchObject({ outcome: "waiting", done_count: 1, missed_count: 0 });
      // Yesterday's message no longer answers today's.
      await react(post.id, "👍", false);
      await react(post.id, "👍");
      expect((await stored()).outcome).toBe("waiting");

      await runDueReminders(env, at("2030-01-12T13:00:00.000Z"));
      expect(await stored()).toMatchObject({ outcome: "waiting", done_count: 1, missed_count: 1 });
      expect(await messages()).toHaveLength(3);
    });

    it("never plans a follow-up at night or after the next time it repeats", () => {
      const plan = (iso: string, next?: string) => nextFollowUp(at(iso), SAST, next ?? null);
      expect(plan("2030-01-10T13:00:00.000Z")).toBe("2030-01-10T14:00:00.000Z");
      expect(plan("2030-01-10T13:00:20.000Z")).toBe("2030-01-10T14:01:00.000Z");
      // 21:30 and 03:00 local both wait for 07:00.
      expect(plan("2030-01-10T19:30:00.000Z")).toBe("2030-01-11T05:00:00.000Z");
      expect(plan("2030-01-11T01:00:00.000Z")).toBe("2030-01-11T05:00:00.000Z");
      expect(plan("2030-01-10T19:30:00.000Z", "2030-01-11T05:00:00.000Z")).toBeNull();
    });

    it("lets the agent mark it done or ask again later, only for its own reminders", async () => {
      const { owner, agent, conversation } = await sendReminder("daily");
      const ctx = {
        db: env.DB,
        ownerId: owner.id,
        agentUserId: agent.userId,
        conversationId: conversation.id,
        timeZone: SAST,
        now: at("2030-01-10T13:10:00.000Z"),
      };
      const run = (name: string, args: Record<string, unknown>, context = ctx) =>
        runAgentTool(
          { id: "t", type: "function", function: { name, arguments: JSON.stringify(args) } },
          context
        );

      expect(await run("snooze_reminder", { id: "r1", in_minutes: 20 })).toMatchObject({
        ok: true,
        message: `I'll ask you again about "Buy milk" at 15:30.`,
      });
      // Its normal time is untouched, and it cannot be pushed past it.
      expect(await stored()).toMatchObject({
        remind_at: "2030-01-11T13:00:00.000Z",
        follow_up_at: "2030-01-10T13:30:00.000Z",
      });
      expect(await run("snooze_reminder", { id: "r1", date: "2030-01-12", time: "09:00" })).toMatchObject({
        ok: false,
      });
      expect(await run("list_reminders", {})).toMatchObject({
        reminders: [{ id: "r1", outcome: "sent, waiting for an answer" }],
      });
      expect(await run("complete_reminder", { id: "r1" }, { ...ctx, agentUserId: owner.id })).toMatchObject({
        ok: false,
      });
      expect(await run("complete_reminder", { id: "r1" })).toMatchObject({ ok: true });
      expect(await stored()).toMatchObject({ outcome: "done", follow_up_at: null });
    });

    it("is marked done and opened again from the Automations tab", async () => {
      const { owner } = await sendReminder();
      const put = (token: string, body: unknown) =>
        api(`${REMINDERS}/r1/outcome`, token, "PUT", body);
      const other = await register("other@example.com");
      expect((await put(other.token, { done: true })).status).toBe(404);
      expect((await put(owner.token, { done: "yes" })).status).toBe(400);

      const done = (await (await put(owner.token, { done: true })).json()) as {
        reminder: { outcome: string; outcomeAt: string };
      };
      expect(done.reminder.outcome).toBe("done");
      const open = (await (await put(owner.token, { done: false })).json()) as {
        reminder: { outcome: string; followUpAt: string | null };
      };
      expect(open.reminder).toMatchObject({ outcome: "waiting", followUpAt: expect.any(String) });

      // A new time starts over.
      const remindAt = new Date(Date.now() + 3_600_000).toISOString();
      await api(`${REMINDERS}/r1`, owner.token, "PATCH", { remindAt });
      expect(await stored()).toMatchObject({ status: "scheduled", outcome: null, follow_up_at: null });
    });

    it("takes the 👍 back when the reminder could not be saved", async () => {
      const { owner, conversation, messages, post } = await sendReminder();
      await env.DB.prepare(
        `CREATE TRIGGER refuse_outcome BEFORE UPDATE OF outcome ON reminders
         BEGIN SELECT RAISE(ABORT, 'no'); END`
      ).run();
      try {
        const res = await api(
          `${CHATS}/${conversation.id}/messages/${post.id}/reactions`,
          owner.token,
          "PUT",
          { emoji: "👍", active: true }
        );
        expect(res.status).toBe(503);
      } finally {
        await env.DB.prepare("DROP TRIGGER refuse_outcome").run();
      }
      expect((await messages()).at(-1)!.reactions).toEqual(post.reactions);
    });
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

  describe("dates", () => {
    /** Runs one tool as if it were `now`, and returns its result. */
    async function toolAt(now: string) {
      const { owner, agent, conversation } = await setUp();
      return async (name: string, args: Record<string, unknown>) =>
        (await runAgentTool(
          { id: "call", type: "function", function: { name, arguments: JSON.stringify(args) } },
          {
            db: env.DB,
            ownerId: owner.id,
            agentUserId: agent.userId,
            conversationId: conversation.id,
            timeZone: SAST,
            now: new Date(now),
          }
        )) as { ok: boolean; message?: string; error?: string; suggestions?: string[]; next_step?: string };
    }

    // 00:30 on Tuesday 22 Dec in Johannesburg, while it is still Monday 21 Dec in UTC.
    const JUST_AFTER_MIDNIGHT = "2026-12-21T22:30:00.000Z";
    // 14:05 on Tuesday 22 Dec in Johannesburg.
    const AFTERNOON = "2026-12-22T12:05:00.000Z";

    it("resolves day words in the owner's time zone", async () => {
      const run = await toolAt(JUST_AFTER_MIDNIGHT);
      const cases: Array<[string, string]> = [
        ["today", "2026-12-22T08:00:00.000Z"],
        ["Tomorrow", "2026-12-23T08:00:00.000Z"],
        ["tuesday", "2026-12-22T08:00:00.000Z"],
        ["friday", "2026-12-25T08:00:00.000Z"],
        ["monday", "2026-12-28T08:00:00.000Z"],
        ["2026-12-31", "2026-12-31T08:00:00.000Z"],
      ];
      for (const [date, expected] of cases) {
        await env.DB.prepare("DELETE FROM reminders").run();
        expect(await run("create_reminder", { title: "Call", time: "10:00", date })).toMatchObject({ ok: true });
        expect((await reminderRows())[0].remind_at, date).toBe(expected);
      }
    });

    it("confirms which day was saved", async () => {
      const run = await toolAt(JUST_AFTER_MIDNIGHT);
      const today = await run("create_reminder", { title: "Call", time: "10:00", date: "today" });
      expect(today.message).toContain("for today, Tue");
      const tomorrow = await run("create_reminder", { title: "Call", time: "10:00", date: "tomorrow" });
      expect(tomorrow.message).toContain("for tomorrow, Wed");
    });

    it("suggests other times when today's time has passed", async () => {
      const run = await toolAt(AFTERNOON);
      const result = await run("create_reminder", { title: "Call", time: "10:00", date: "today" });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("already passed");
      expect(result.suggestions).toHaveLength(3);
      expect(result.suggestions![0]).toMatch(/^today, .*22:00$/);
      expect(result.suggestions![1]).toMatch(/^today, .*15:00$/);
      expect(result.suggestions![2]).toMatch(/^tomorrow, .*10:00$/);
      expect(await reminderRows()).toEqual([]);
    });

    it("refuses yesterday and points back to today", async () => {
      const run = await toolAt(JUST_AFTER_MIDNIGHT);
      for (const date of ["2026-12-21", "yesterday"]) {
        const result = await run("create_reminder", { title: "Call", time: "10:00", date });
        expect(result.ok).toBe(false);
        expect(result.next_step).toContain("with date today");
        expect(result.suggestions![0]).toMatch(/^today, .*10:00$/);
      }
      expect(await reminderRows()).toEqual([]);
    });

    it("moves a weekday to next week when its time has passed today", async () => {
      const run = await toolAt(AFTERNOON);
      await run("create_reminder", { title: "Call", time: "10:00", date: "tuesday" });
      expect((await reminderRows())[0].remind_at).toBe("2026-12-29T08:00:00.000Z");
    });

    it("keeps the day when only the time changes, and the time when only the day changes", async () => {
      const run = await toolAt(JUST_AFTER_MIDNIGHT);
      await run("create_reminder", { title: "Call", time: "10:00", date: "friday" });
      const { id } = (await reminderRows())[0];
      await run("update_reminder", { id, time: "16:00" });
      expect((await reminderRows())[0].remind_at).toBe("2026-12-25T14:00:00.000Z");
      await run("update_reminder", { id, date: "tomorrow" });
      expect((await reminderRows())[0].remind_at).toBe("2026-12-23T14:00:00.000Z");
    });

    it("gives the model today's date and calendar on every reply", async () => {
      const { owner, conversation } = await setUp();
      script = [{ content: "[Sent Tue 22 Dec 2026, 10:00] Hello!" }];
      await say(owner.token, conversation.id, "Hi");
      const system = modelRequests[0].messages[0].content;
      const { year, month, day } = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", { timeZone: SAST, year: "numeric", month: "2-digit", day: "2-digit" })
          .formatToParts(new Date())
          .map((part) => [part.type, part.value])
      );
      expect(system).toContain(`- today: ${year}-${month}-${day} (`);
      // A stamp the model copies onto its reply never reaches the owner.
      expect((await messagesOf(owner.token, conversation.id)).at(-1)?.text).toBe("Hello!");
    });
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

  it("lists the coming days in local time, across a year end", () => {
    // 01:00 on 31 Dec in Johannesburg, still 30 Dec in UTC.
    const lines = describeCalendar(Date.parse("2026-12-30T23:00:00.000Z"), SAST).split("\n");
    expect(lines).toHaveLength(9);
    expect(lines.slice(0, 4)).toEqual([
      "- yesterday: 2026-12-30 (Wednesday)",
      "- today: 2026-12-31 (Thursday)",
      "- tomorrow: 2027-01-01 (Friday)",
      "- in 2 days: 2027-01-02 (Saturday)",
    ]);
  });

  it("strips only a leading stamp from a reply", () => {
    expect(stripMessageStamp("[Sent Tue 22 Dec 2026, 10:00] Hi")).toBe("Hi");
    expect(stripMessageStamp("See [Sent items] there")).toBe("See [Sent items] there");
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
