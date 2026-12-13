import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const AUTH = "http://localhost/api/v1/auth";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<string> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `192.0.2.${ipCounter % 250}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

function patchMe(token: string | null, body: unknown) {
  return SELF.fetch(`${AUTH}/me`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function me(token: string) {
  const res = await SELF.fetch(`${AUTH}/me`, { headers: { Authorization: `Bearer ${token}` } });
  return ((await res.json()) as { user: { username: string | null; email: string } }).user;
}

describe("usernames", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("starts with no username and requires authentication to change it", async () => {
    const token = await register("user-a@example.com");
    expect((await me(token)).username).toBeNull();
    expect((await patchMe(null, { username: "abc" })).status).toBe(401);
  });

  it("sets, normalizes and persists a username", async () => {
    const token = await register("user-b@example.com");
    const res = await patchMe(token, { username: "  Siso_Dev1 " });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { username: string } }).user.username).toBe("siso_dev1");
    expect((await me(token)).username).toBe("siso_dev1");
  });

  it("includes the username in the login response", async () => {
    const token = await register("user-login@example.com");
    await patchMe(token, { username: "loginuser" });
    const res = await SELF.fetch(`${AUTH}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer" },
      body: JSON.stringify({ email: "user-login@example.com", password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { username: string } }).user.username).toBe("loginuser");
  });

  it("rejects usernames that are taken, case-insensitively, but allows keeping your own", async () => {
    const a = await register("user-c@example.com");
    const b = await register("user-d@example.com");
    expect((await patchMe(a, { username: "taken_name" })).status).toBe(200);
    expect((await patchMe(b, { username: "Taken_Name" })).status).toBe(409);
    expect((await patchMe(a, { username: "taken_name" })).status).toBe(200);
    expect((await me(b)).username).toBeNull();
  });

  it("lets a user clear their username and frees it for others", async () => {
    const a = await register("user-e@example.com");
    const b = await register("user-f@example.com");
    await patchMe(a, { username: "freed_up" });
    expect((await patchMe(a, { username: null })).status).toBe(200);
    expect((await me(a)).username).toBeNull();
    expect((await patchMe(a, { username: "freed_up" })).status).toBe(200);
    expect((await patchMe(a, { username: "" })).status).toBe(200);
    expect((await patchMe(b, { username: "freed_up" })).status).toBe(200);
  });

  it("validates the username", async () => {
    const token = await register("user-g@example.com");
    for (const bad of ["ab", "a".repeat(21), "has space", "emoji😀name", "bad-dash", "Admin", "root"]) {
      expect((await patchMe(token, { username: bad })).status, bad).toBe(400);
    }
    expect((await patchMe(token, { username: 5 })).status).toBe(400);
    expect((await patchMe(token, {})).status).toBe(400);
    expect((await me(token)).username).toBeNull();
  });

  it("rate limits profile updates", async () => {
    const token = await register("user-h@example.com");
    let last = 200;
    for (let i = 0; i < 21; i += 1) {
      last = (await patchMe(token, { username: `name_${i}` })).status;
    }
    expect(last).toBe(429);
  });
});
