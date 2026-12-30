import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { aiLimitResetDay, aiMonth, DEFAULT_AI_LIMIT_CENTS } from "../src/lib/ai-limits.ts";
import type { Agent } from "../src/lib/agents.ts";
import type { ConversationSummary } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";
import { resendBehavior, sentEmails } from "./mock-resend.ts";

const API = "http://localhost/api/v1";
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
    body: JSON.stringify({ email, password: "StrongPassword123!" }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  return { id: body.user.id, token: body.sessionToken };
}

function api(path: string, token: string, method = "GET", body?: unknown): Promise<Response> {
  return SELF.fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

type AdminAi = { limitCents: number; isCustomLimit: boolean; defaultLimitCents: number; spent: number };

describe("monthly AI limit", () => {
  let modelCalls: number;
  let replyCost: number;

  beforeEach(async () => {
    modelCalls = 0;
    replyCost = 0.2;
    // On top of the Resend mock, which restores the real fetch after each test.
    const next = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== OPENROUTER_API_URL) {
        return next(input, init);
      }
      modelCalls += 1;
      return Response.json({
        model: "mock/model",
        choices: [{ message: { content: "Okay." }, finish_reason: "stop" }],
        usage: { cost: replyCost },
      });
    }) as typeof fetch;
    await env.DB.batch(
      ["agent_model_calls", "conversations", "notifications", "audit_events", "agents", "sessions", "rate_limits", "users"].map(
        (table) => env.DB.prepare(`DELETE FROM ${table}`)
      )
    );
  });

  async function newAgent(owner: { token: string }, handle: string) {
    const created = await api("/agents", owner.token, "POST", { name: "Pip", handle, color: "green", eyes: 1 });
    const { agent } = (await created.json()) as { agent: Agent };
    const chat = await api("/chats/direct", owner.token, "POST", { peerUserId: agent.userId });
    const { conversation } = (await chat.json()) as { conversation: ConversationSummary };
    /** Sends a message and returns the agent's answer. */
    const ask = async (): Promise<string> => {
      const path = `/chats/${conversation.id}/messages`;
      await api(path, owner.token, "POST", { text: "Hi" });
      await runDurableObjectAlarm(env.CHAT_ROOMS.getByName(conversation.id));
      const { messages } = (await (await api(path, owner.token)).json()) as { messages: { text: string }[] };
      return messages[0].text;
    };
    return { agent, ask };
  }

  async function setUp() {
    const owner = await register("owner@example.com");
    const admin = await register("admin@example.com");
    await env.DB.prepare("UPDATE users SET email_verified = 1").run();
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?1").bind(admin.id).run();
    sentEmails.length = 0;
    const setLimit = (limitCents: unknown, id = owner.id) =>
      api(`/admin/users/${id}/ai-limit`, admin.token, "PUT", { limitCents });
    const usage = async (): Promise<AdminAi> =>
      ((await (await api(`/admin/users/${owner.id}`, admin.token)).json()) as { user: { ai: AdminAi } }).user.ai;
    return { owner, admin, setLimit, usage, ...(await newAgent(owner, "pip_one")) };
  }

  const limitEmails = () => sentEmails.filter((email) => email.subject.includes("AI limit"));

  it("stops replies at the default $0.50 and emails the owner once", async () => {
    expect(DEFAULT_AI_LIMIT_CENTS).toBe(50);
    const { ask, usage } = await setUp();
    expect(await ask()).toBe("Okay.");
    expect(await ask()).toBe("Okay.");
    expect(limitEmails()).toHaveLength(0);
    // $0.60: the reply that crosses the limit still goes out, with the email.
    expect(await ask()).toBe("Okay.");
    expect(limitEmails()).toHaveLength(1);
    expect(limitEmails()[0].to).toEqual(["owner@example.com"]);
    expect(limitEmails()[0].text).toContain("$0.50");
    expect(limitEmails()[0].text).toContain(aiLimitResetDay(new Date()));

    expect(await ask()).toContain("reached your AI limit for this month");
    expect(await ask()).toContain("reached your AI limit for this month");
    expect(modelCalls).toBe(3);
    expect(limitEmails()).toHaveLength(1);

    const ai = await usage();
    expect(ai).toMatchObject({ limitCents: 50, isCustomLimit: false, defaultLimitCents: 50 });
    expect(ai.spent).toBeCloseTo(0.6);
  });

  it("shows users their own limit and spending", async () => {
    expect((await SELF.fetch(`${API}/agents/quota`)).status).toBe(401);
    const { owner, admin, ask, setLimit } = await setUp();
    const quota = async (token: string) => (await api("/agents/quota", token)).json();
    const resetsOn = aiLimitResetDay(new Date());
    expect(await quota(owner.token)).toEqual({ limitCents: 50, spent: 0, resetsOn });
    await ask();
    expect(await quota(owner.token)).toEqual({ limitCents: 50, spent: 0.2, resetsOn });
    await setLimit(100);
    expect(await quota(owner.token)).toEqual({ limitCents: 100, spent: 0.2, resetsOn });
    expect(await quota(admin.token)).toEqual({ limitCents: 50, spent: 0, resetsOn });
  });

  it("shares one limit across a user's agents, and deleting an agent does not reset it", async () => {
    const { owner, agent, ask } = await setUp();
    replyCost = 0.5;
    await ask();
    expect((await api(`/agents/${agent.userId}`, owner.token, "DELETE")).status).toBe(204);
    const second = await newAgent(owner, "pip_two");
    expect(await second.ask()).toContain("reached your AI limit");
    expect(modelCalls).toBe(1);

    // Someone else is not affected.
    const other = await register("other@example.com");
    expect(await (await newAgent(other, "pip_other")).ask()).toBe("Okay.");
  });

  it("lets an admin raise and lower the limit, and emails again at the new one", async () => {
    const { ask, setLimit, usage } = await setUp();
    replyCost = 0.5;
    await ask();
    expect(limitEmails()).toHaveLength(1);

    const raised = await setLimit(100);
    expect(raised.status).toBe(200);
    expect(await raised.json()).toEqual({
      ai: { limitCents: 100, isCustomLimit: true, defaultLimitCents: 50, spent: 0.5 },
    });
    expect(await ask()).toBe("Okay.");
    expect(limitEmails()).toHaveLength(2);
    expect(limitEmails()[1].text).toContain("$1.00");

    await setLimit(500);
    expect(await ask()).toBe("Okay.");
    // Lowered below what is already spent: refused and emailed on the next message.
    await setLimit(25);
    expect(limitEmails()).toHaveLength(2);
    expect(await ask()).toContain("reached your AI limit");
    expect(limitEmails()).toHaveLength(3);

    await setLimit(null);
    expect(await usage()).toMatchObject({ limitCents: 50, isCustomLimit: false });
    await setLimit(0);
    expect(await usage()).toMatchObject({ limitCents: 0, isCustomLimit: true });
    // $0 turns replies off without a "you used all of your $0.00" email.
    await env.DB.prepare("UPDATE user_ai_spend SET limit_email_at = NULL").run();
    expect(await ask()).toContain("reached your AI limit");
    expect(limitEmails()).toHaveLength(3);
  });

  it("only lets admins change a limit, and checks the amount", async () => {
    const { owner, admin, setLimit } = await setUp();
    const path = `/admin/users/${owner.id}/ai-limit`;
    expect((await api(path, owner.token, "PUT", { limitCents: 9999 })).status).toBe(403);
    for (const bad of [-1, 1.5, "50", undefined, 100_001]) {
      expect((await setLimit(bad)).status).toBe(400);
    }
    expect((await setLimit(100, "missing")).status).toBe(404);
    expect((await setLimit(100, admin.id)).status).toBe(200);
    await setLimit(100);
    const events = await env.DB.prepare(
      "SELECT user_id FROM audit_events WHERE event = 'admin_ai_limit_changed' ORDER BY created_at"
    ).all<{ user_id: string }>();
    expect(events.results.map((row) => row.user_id).sort()).toEqual([admin.id, owner.id].sort());
  });

  it("starts again in a new month", async () => {
    const { owner, ask, usage } = await setUp();
    await env.DB.prepare("INSERT INTO user_ai_spend (user_id, month, cost) VALUES (?1, '2020-01', 9)")
      .bind(owner.id)
      .run();
    expect(await ask()).toBe("Okay.");
    expect((await usage()).spent).toBeCloseTo(0.2);
    expect(aiMonth(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(aiLimitResetDay(new Date("2026-12-31T23:59:59Z"))).toBe("1 January");
  });

  it("never emails an unverified address, and tries again after a failed send", async () => {
    const { owner, ask } = await setUp();
    replyCost = 0.5;
    await env.DB.prepare("UPDATE users SET email_verified = 0 WHERE id = ?1").bind(owner.id).run();
    await ask();
    expect(limitEmails()).toHaveLength(0);

    await env.DB.prepare("UPDATE users SET email_verified = 1 WHERE id = ?1").bind(owner.id).run();
    resendBehavior.failWithStatus = 500;
    expect(await ask()).toContain("reached your AI limit");
    resendBehavior.failWithStatus = null;
    await ask();
    expect(limitEmails()).toHaveLength(1);
  });
});
