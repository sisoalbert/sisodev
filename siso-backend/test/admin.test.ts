import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const API = "http://localhost/api/v1";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<{ token: string; id: string }> {
  ipCounter += 1;
  const res = await SELF.fetch(`${API}/auth/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `192.0.2.${ipCounter % 250}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  return { token: body.sessionToken, id: body.user.id };
}

async function makeAdmin(id: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?1").bind(id).run();
}

function call(token: string | null, path: string, init: RequestInit = {}) {
  return SELF.fetch(`${API}/admin${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

describe("admin API", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM audit_events"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("gives new accounts the user role", async () => {
    const { id } = await register("plain@example.com");
    const row = await env.DB.prepare("SELECT role FROM users WHERE id = ?1")
      .bind(id)
      .first<{ role: string }>();
    expect(row?.role).toBe("user");
  });

  it("rejects anonymous and non-admin callers", async () => {
    const { token } = await register("plain@example.com");
    expect((await call(null, "/me")).status).toBe(401);
    for (const path of ["/me", "/stats", "/users", "/audit-events"]) {
      expect((await call(token, path)).status).toBe(403);
    }
  });

  it("serves stats, the user list and user details to admins", async () => {
    const admin = await register("admin@example.com");
    await makeAdmin(admin.id);
    const other = await register("someone@example.com");

    const me = await call(admin.token, "/me");
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { role: string } }).user.role).toBe("admin");

    const stats = (await (await call(admin.token, "/stats")).json()) as {
      users: { total: number; admins: number };
      signupsByDay: { day: string; count: number }[];
    };
    expect(stats.users.total).toBe(2);
    expect(stats.users.admins).toBe(1);
    expect(stats.signupsByDay).toHaveLength(30);
    expect(stats.signupsByDay.at(-1)?.count).toBe(2);

    const list = (await (await call(admin.token, "/users?q=someone")).json()) as {
      users: Record<string, unknown>[];
      total: number;
    };
    expect(list.total).toBe(1);
    expect(list.users[0].email).toBe("someone@example.com");
    expect(list.users[0]).not.toHaveProperty("password_hash");
    expect(list.users[0]).not.toHaveProperty("passwordHash");

    // LIKE wildcards are matched literally.
    const wildcard = (await (await call(admin.token, "/users?q=%25")).json()) as { total: number };
    expect(wildcard.total).toBe(0);

    const admins = (await (await call(admin.token, "/users?role=admin")).json()) as {
      total: number;
    };
    expect(admins.total).toBe(1);

    const detail = await call(admin.token, `/users/${other.id}`);
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      sessions: Record<string, unknown>[];
      events: { event: string }[];
    };
    expect(detailBody.sessions).toHaveLength(1);
    expect(detailBody.sessions[0]).not.toHaveProperty("ipAddress");
    expect(detailBody.events.map((e) => e.event)).toContain("signup");

    expect((await call(admin.token, "/users/missing")).status).toBe(404);
  });

  it("changes roles but never the admin's own", async () => {
    const admin = await register("admin@example.com");
    await makeAdmin(admin.id);
    const other = await register("someone@example.com");

    const self = await call(admin.token, `/users/${admin.id}`, {
      method: "PATCH",
      body: JSON.stringify({ role: "user" }),
    });
    expect(self.status).toBe(400);

    const bad = await call(admin.token, `/users/${other.id}`, {
      method: "PATCH",
      body: JSON.stringify({ role: "root" }),
    });
    expect(bad.status).toBe(400);

    const promote = await call(admin.token, `/users/${other.id}`, {
      method: "PATCH",
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promote.status).toBe(200);
    expect((await call(other.token, "/me")).status).toBe(200);

    const demote = await call(admin.token, `/users/${other.id}`, {
      method: "PATCH",
      body: JSON.stringify({ role: "user" }),
    });
    expect(demote.status).toBe(200);
    // The role is read fresh on each request, so the demotion applies at once.
    expect((await call(other.token, "/me")).status).toBe(403);

    const audit = (await (
      await call(admin.token, "/audit-events?event=admin_role_changed")
    ).json()) as { events: { userId: string; email: string }[] };
    expect(audit.events).toHaveLength(2);
    expect(audit.events[0].email).toBe("someone@example.com");
  });

  it("revokes another user's sessions", async () => {
    const admin = await register("admin@example.com");
    await makeAdmin(admin.id);
    const other = await register("someone@example.com");

    expect(
      (await call(admin.token, `/users/${admin.id}/revoke-sessions`, { method: "POST" })).status
    ).toBe(400);

    const res = await call(admin.token, `/users/${other.id}/revoke-sessions`, { method: "POST" });
    expect(res.status).toBe(200);

    const me = await SELF.fetch(`${API}/auth/me`, {
      headers: { Authorization: `Bearer ${other.token}` },
    });
    expect(me.status).toBe(401);
  });

  it("pages the audit log", async () => {
    const admin = await register("admin@example.com");
    await makeAdmin(admin.id);
    await register("a@example.com");
    await register("b@example.com");

    const first = (await (await call(admin.token, "/audit-events?limit=2")).json()) as {
      events: { id: string }[];
      nextBefore: string | null;
    };
    expect(first.events).toHaveLength(2);
    expect(first.nextBefore).not.toBeNull();

    const second = (await (
      await call(admin.token, `/audit-events?limit=2&before=${encodeURIComponent(first.nextBefore!)}`)
    ).json()) as { events: { id: string }[] };
    expect(second.events.length).toBeGreaterThan(0);
    expect(second.events.map((e) => e.id)).not.toContain(first.events[0].id);
  });
});
