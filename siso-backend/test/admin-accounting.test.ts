import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { pruneAgentModelCalls } from "../src/lib/agent-costs.ts";

const API = "http://localhost/api/v1";
const ACCOUNTING = `${API}/admin/accounting`;

type Accounting = {
  balance: number;
  added: number;
  spent: number;
  callsWithoutCost: number;
  totalEntries: number;
  entries: { amount: number; note: string; addedBy: string | null }[];
};

let ip = 0;

async function register(email: string, admin: boolean): Promise<{ id: string; token: string }> {
  ip += 1;
  const res = await SELF.fetch(`${API}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", "CF-Connecting-IP": `198.51.100.${ip}` },
    body: JSON.stringify({ email, password: "StrongPassword123!" }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  if (admin) {
    await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?1").bind(body.user.id).run();
  }
  return { id: body.user.id, token: body.sessionToken };
}

const add = (token: string, body: unknown) =>
  SELF.fetch(`${ACCOUNTING}/entries`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function read(token: string): Promise<Accounting> {
  const res = await SELF.fetch(ACCOUNTING, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as Accounting;
}

async function insertCall(id: string, cost: number | null, createdAt = new Date().toISOString(), ok = 1) {
  await env.DB.prepare(
    `INSERT INTO agent_model_calls (id, created_at, agent_user_id, run_id, call_index, attempt,
       requested_model, ok, duration_ms, cost) VALUES (?1, ?2, 'agent', ?1, 1, 1, 'm', ?4, 10, ?3)`
  )
    .bind(id, createdAt, cost, ok)
    .run();
}

describe("admin accounting", () => {
  beforeEach(async () => {
    ip = 0;
    await env.DB.batch([
      ...["accounting_entries", "agent_model_calls", "sessions", "rate_limits", "users"].map((table) =>
        env.DB.prepare(`DELETE FROM ${table}`)
      ),
      env.DB.prepare("UPDATE accounting_pruned_costs SET cost = 0"),
    ]);
  });

  it("starts at zero", async () => {
    const admin = await register("admin@example.com", true);
    expect(await read(admin.token)).toEqual({
      balance: 0,
      added: 0,
      spent: 0,
      callsWithoutCost: 0,
      totalEntries: 0,
      entries: [],
    });
  });

  it("takes the cost of each model call off the money added", async () => {
    const admin = await register("admin@example.com", true);
    expect((await add(admin.token, { amountCents: 500, note: "  First top-up " })).status).toBe(201);
    await insertCall("a", 0.1);
    await insertCall("b", 0.2);
    await insertCall("free", 0);
    await insertCall("unknown", null);
    await insertCall("failed", null, undefined, 0);
    expect(await read(admin.token)).toMatchObject({
      balance: 4.7,
      added: 5,
      spent: 0.3,
      callsWithoutCost: 1,
      entries: [{ amount: 5, note: "First top-up", addedBy: "admin@example.com" }],
    });
  });

  it("allows corrections and a negative balance", async () => {
    const admin = await register("admin@example.com", true);
    await add(admin.token, { amountCents: 500 });
    await add(admin.token, { amountCents: -500, note: "Typo" });
    await insertCall("a", 0.25);
    expect(await read(admin.token)).toMatchObject({ balance: -0.25, added: 0, totalEntries: 2 });
  });

  it("keeps the balance when old calls are pruned", async () => {
    const admin = await register("admin@example.com", true);
    const now = new Date();
    const old = new Date(now.getTime() - 366 * 86_400_000).toISOString();
    await add(admin.token, { amountCents: 500 });
    await insertCall("old", 1, old);
    await insertCall("old-unknown", null, old);
    await insertCall("new", 0.5);
    expect((await read(admin.token)).balance).toBe(3.5);
    expect(await pruneAgentModelCalls(env.DB, now)).toBe(2);
    expect(await read(admin.token)).toMatchObject({ balance: 3.5, spent: 1.5 });
    expect(await pruneAgentModelCalls(env.DB, now)).toBe(0);
    expect((await read(admin.token)).balance).toBe(3.5);
  });

  it("keeps an entry when the admin who added it is deleted", async () => {
    const admin = await register("admin@example.com", true);
    const other = await register("other@example.com", true);
    await add(other.token, { amountCents: 500 });
    await env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(other.id).run();
    expect(await read(admin.token)).toMatchObject({ balance: 5, entries: [{ amount: 5, addedBy: null }] });
  });

  it("rejects bad amounts and notes", async () => {
    const admin = await register("admin@example.com", true);
    for (const body of [
      null,
      {},
      { amountCents: 0 },
      { amountCents: 1.5 },
      { amountCents: "500" },
      { amountCents: 100_000_001 },
      { amountCents: 500, note: 5 },
      { amountCents: 500, note: "x".repeat(201) },
    ]) {
      expect((await add(admin.token, body)).status).toBe(400);
    }
    expect((await read(admin.token)).totalEntries).toBe(0);
  });

  it("is for admins only", async () => {
    const user = await register("user@example.com", false);
    expect((await SELF.fetch(ACCOUNTING)).status).toBe(401);
    expect(
      (await SELF.fetch(ACCOUNTING, { headers: { Authorization: `Bearer ${user.token}` } })).status
    ).toBe(403);
    expect((await add(user.token, { amountCents: 500 })).status).toBe(403);
  });
});
