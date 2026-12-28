import { createScheduledController, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { nextOccurrence, runDueReminders, runReminderFollowUps } from "../src/lib/reminders.ts";
import { resendBehavior, sentEmails } from "./mock-resend.ts";

const AUTH = "http://localhost/api/v1/auth";
const REMINDERS = "http://localhost/api/v1/reminders";
const PASSWORD = "StrongPassword123!";
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let ipCounter = 0;

async function register(email: string, { verified = true } = {}): Promise<string> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `198.51.100.${ipCounter % 250}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  if (verified) {
    await env.DB.prepare("UPDATE users SET email_verified = 1 WHERE email = ?1").bind(email).run();
  }
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

function call(token: string | null, path: string, method = "GET", body?: unknown) {
  return SELF.fetch(`${REMINDERS}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

type Reminder = {
  id: string;
  title: string;
  notes: string;
  remindAt: string;
  repeat: "none" | "daily" | "weekly";
  status: "scheduled" | "sent" | "failed";
  lastSentAt: string | null;
};

async function create(token: string, body: Record<string, unknown>): Promise<Reminder> {
  const res = await call(token, "", "POST", body);
  expect(res.status).toBe(201);
  return ((await res.json()) as { reminder: Reminder }).reminder;
}

async function list(token: string): Promise<Reminder[]> {
  return ((await (await call(token, "")).json()) as { reminders: Reminder[] }).reminders;
}

function inMinutes(minutes: number): string {
  return new Date(Date.now() + minutes * MINUTE).toISOString();
}

describe("reminders API", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM reminders"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("requires authentication", async () => {
    expect((await call(null, "")).status).toBe(401);
    expect((await call(null, "", "POST", { title: "x", remindAt: inMinutes(5) })).status).toBe(401);
  });

  it("requires a verified email to create reminders", async () => {
    const token = await register("unverified@example.com", { verified: false });
    const res = await call(token, "", "POST", { title: "Water plants", remindAt: inMinutes(5) });
    expect(res.status).toBe(403);
  });

  it("keeps an email reminder waiting until it is marked done, without follow-ups", async () => {
    const token = await register("outcome@example.com");
    const created = await call(token, "", "POST", { title: "Pay rent", remindAt: inMinutes(5) });
    const { reminder } = (await created.json()) as { reminder: { id: string } };
    const later = new Date(Date.now() + 6 * MINUTE);
    await runDueReminders(env, later);
    const row = () =>
      env.DB.prepare("SELECT status, outcome, follow_up_at FROM reminders WHERE id = ?1")
        .bind(reminder.id)
        .first();
    expect(await row()).toEqual({ status: "sent", outcome: "waiting", follow_up_at: null });
    expect(await runReminderFollowUps(env, new Date(later.getTime() + DAY))).toMatchObject({ due: 0 });

    const res = await call(token, `/${reminder.id}/outcome`, "PUT", { done: true });
    expect(res.status).toBe(200);
    expect(await row()).toEqual({ status: "sent", outcome: "done", follow_up_at: null });
  });

  it("creates, lists, updates and deletes a reminder", async () => {
    const token = await register("rem-a@example.com");

    const reminder = await create(token, {
      title: "  Call\n mom  ",
      notes: "Ask about Sunday",
      remindAt: inMinutes(30),
      repeat: "weekly",
    });
    expect(reminder).toMatchObject({
      title: "Call mom",
      notes: "Ask about Sunday",
      repeat: "weekly",
      status: "scheduled",
      lastSentAt: null,
    });

    expect((await list(token)).map((r) => r.id)).toEqual([reminder.id]);

    const patched = await call(token, `/${reminder.id}`, "PATCH", { repeat: "daily" });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { reminder: Reminder }).reminder.repeat).toBe("daily");

    expect((await call(token, `/${reminder.id}`, "DELETE")).status).toBe(204);
    expect(await list(token)).toEqual([]);
    expect((await call(token, `/${reminder.id}`, "DELETE")).status).toBe(404);
  });

  it("validates input", async () => {
    const token = await register("rem-b@example.com");
    const bad = [
      { remindAt: inMinutes(5) },
      { title: "x" },
      { title: "", remindAt: inMinutes(5) },
      { title: "x", remindAt: "not a date" },
      { title: "x", remindAt: inMinutes(-10) },
      { title: "x", remindAt: new Date(Date.now() + 400 * DAY).toISOString() },
      { title: "x", remindAt: inMinutes(5), repeat: "hourly" },
      { title: "x".repeat(121), remindAt: inMinutes(5) },
    ];
    for (const body of bad) {
      expect((await call(token, "", "POST", body)).status).toBe(400);
    }
  });

  it("keeps reminders private to their owner", async () => {
    const owner = await register("rem-owner@example.com");
    const other = await register("rem-other@example.com");
    const reminder = await create(owner, { title: "Mine", remindAt: inMinutes(5) });

    expect(await list(other)).toEqual([]);
    expect((await call(other, `/${reminder.id}`, "PATCH", { title: "Hacked" })).status).toBe(404);
    expect((await call(other, `/${reminder.id}`, "DELETE")).status).toBe(404);
  });
});

describe("reminders cron", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM reminders"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("emails a due one-off reminder exactly once", async () => {
    const token = await register("cron-a@example.com");
    const reminder = await create(token, {
      title: "Pay <rent>",
      notes: "Before noon",
      remindAt: inMinutes(5),
    });
    sentEmails.length = 0;

    // Not due yet.
    expect((await runDueReminders(env, new Date())).due).toBe(0);
    expect(sentEmails).toHaveLength(0);

    const later = new Date(Date.now() + 6 * MINUTE);
    expect(await runDueReminders(env, later)).toMatchObject({ due: 1, sent: 1 });
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toEqual(["cron-a@example.com"]);
    expect(sentEmails[0].subject).toBe("Reminder: Pay <rent>");
    expect(sentEmails[0].text).toContain("Before noon");
    expect(sentEmails[0].html).toContain("Pay &lt;rent&gt;");
    expect(sentEmails[0].html).not.toContain("<rent>");

    const [after] = await list(token);
    expect(after).toMatchObject({ id: reminder.id, status: "sent", lastSentAt: later.toISOString() });

    // A second run does nothing.
    expect((await runDueReminders(env, new Date(later.getTime() + MINUTE))).due).toBe(0);
    expect(sentEmails).toHaveLength(1);
  });

  it("moves a repeating reminder to its next occurrence", async () => {
    const token = await register("cron-b@example.com");
    const remindAt = inMinutes(1);
    await create(token, { title: "Stand up", remindAt, repeat: "daily" });
    sentEmails.length = 0;

    // Three days late: one email, and the missed days are skipped.
    const now = new Date(Date.parse(remindAt) + 3 * DAY + 10 * MINUTE);
    expect(await runDueReminders(env, now)).toMatchObject({ sent: 1 });
    expect(sentEmails).toHaveLength(1);

    const [after] = await list(token);
    expect(after.status).toBe("scheduled");
    expect(after.remindAt).toBe(new Date(Date.parse(remindAt) + 4 * DAY).toISOString());
  });

  it("marks one-off reminders as failed when the email cannot be sent", async () => {
    const token = await register("cron-c@example.com");
    await create(token, { title: "Flaky", remindAt: inMinutes(1) });
    resendBehavior.failWithStatus = 500;

    expect(await runDueReminders(env, new Date(Date.now() + 2 * MINUTE))).toMatchObject({
      failed: 1,
    });
    const [after] = await list(token);
    expect(after.status).toBe("failed");
    expect(after.lastSentAt).toBeNull();
  });

  it("never emails accounts whose email is not verified", async () => {
    const token = await register("cron-d@example.com");
    await create(token, { title: "Secret", remindAt: inMinutes(1) });
    await env.DB.prepare("UPDATE users SET email_verified = 0").run();
    sentEmails.length = 0;

    expect(await runDueReminders(env, new Date(Date.now() + 2 * MINUTE))).toMatchObject({
      skipped: 1,
      sent: 0,
    });
    expect(sentEmails).toHaveLength(0);
    expect((await list(token))[0].status).toBe("failed");
  });

  it("runs from the Worker's scheduled handler", async () => {
    const token = await register("cron-e@example.com");
    await create(token, { title: "From cron", remindAt: inMinutes(1) });
    sentEmails.length = 0;

    const controller = createScheduledController({
      scheduledTime: new Date(Date.now() + 2 * MINUTE),
      cron: "* * * * *",
    });
    await worker.scheduled(controller, env as never);

    expect(sentEmails.map((email) => email.subject)).toEqual(["Reminder: From cron"]);
  });
});

describe("nextOccurrence", () => {
  it("returns null for one-off reminders and the next future slot otherwise", () => {
    const start = "2026-01-01T09:00:00.000Z";
    expect(nextOccurrence(start, "none", new Date(start))).toBeNull();
    expect(nextOccurrence(start, "daily", new Date(start))).toBe("2026-01-02T09:00:00.000Z");
    expect(nextOccurrence(start, "weekly", new Date("2026-01-20T00:00:00.000Z"))).toBe(
      "2026-01-22T09:00:00.000Z"
    );
  });
});
