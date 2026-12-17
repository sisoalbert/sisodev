import { createScheduledController, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { detectPlatform, pruneAuditEvents, requestOrigin } from "../src/lib/audit.ts";

const PASSWORD = "StrongPassword123!";
const ANDROID_UA = "okhttp/4.9.2";
const CAPE_TOWN = { country: "ZA", city: "Cape Town", asOrganization: "Dimension Data" };

type AuditRow = {
  user_id: string | null;
  event: string;
  method: string | null;
  country: string | null;
  city: string | null;
  platform: string | null;
  network: string | null;
};

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return SELF.fetch(`http://localhost/api/v1/auth${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "User-Agent": ANDROID_UA,
      ...headers,
    },
    body: JSON.stringify(body),
    cf: CAPE_TOWN,
  } as RequestInit);
}

async function register(email: string): Promise<{ id: string; token: string }> {
  const res = await post("/register", { email, password: PASSWORD });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { user: { id: string }; sessionToken: string };
  return { id: body.user.id, token: body.sessionToken };
}

async function events(): Promise<AuditRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT user_id, event, method, country, city, platform, network FROM audit_events ORDER BY created_at, rowid"
  ).all<AuditRow>();
  return results;
}

describe("audit events and sign-up origin", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM audit_events"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("records where and how an account was created, without the IP address", async () => {
    const { id } = await register("origin@example.com");

    const user = await env.DB.prepare(
      "SELECT signup_country, signup_city, signup_platform, signup_network FROM users WHERE id = ?1"
    )
      .bind(id)
      .first();
    expect(user).toEqual({
      signup_country: "ZA",
      signup_city: "Cape Town",
      signup_platform: "android",
      signup_network: "Dimension Data",
    });

    expect(await events()).toEqual([
      {
        user_id: id,
        event: "signup",
        method: "password",
        country: "ZA",
        city: "Cape Town",
        platform: "android",
        network: "Dimension Data",
      },
    ]);
  });

  it("records sign-ins, failed sign-ins and sign-outs", async () => {
    const { id } = await register("events@example.com");

    expect((await post("/login", { email: "events@example.com", password: "wrong-password" })).status).toBe(401);
    expect((await post("/login", { email: "nobody@example.com", password: PASSWORD })).status).toBe(401);

    const login = await post("/login", { email: "events@example.com", password: PASSWORD });
    expect(login.status).toBe(200);
    const { sessionToken } = (await login.json()) as { sessionToken: string };

    const auth = { Authorization: `Bearer ${sessionToken}` };
    expect((await post("/logout-all", {}, auth)).status).toBe(204);

    const second = (await (
      await post("/login", { email: "events@example.com", password: PASSWORD })
    ).json()) as { sessionToken: string };
    expect((await post("/logout", {}, { Authorization: `Bearer ${second.sessionToken}` })).status).toBe(204);

    expect((await events()).map((row) => [row.event, row.user_id])).toEqual([
      ["signup", id],
      ["login_failed", id],
      // An email with no account: recorded without a user, and the email is not stored.
      ["login_failed", null],
      ["login", id],
      ["logout_all", id],
      ["login", id],
      ["logout", id],
    ]);
    const stored = JSON.stringify(await env.DB.prepare("SELECT * FROM audit_events").all());
    expect(stored).not.toContain("nobody@example.com");
  });

  it("drops a deleted account's history and keeps one account_deleted row", async () => {
    const { id, token } = await register("leaving@example.com");
    const other = await register("staying@example.com");

    const res = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "User-Agent": ANDROID_UA,
      },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);

    expect((await events()).map((row) => [row.event, row.user_id])).toEqual([
      ["signup", other.id],
      ["account_deleted", id],
    ]);
  });

  it("prunes events older than the retention window from the hourly scheduled run", async () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    await env.DB.batch(
      [
        ["old", "2026-09-01T00:00:00.000Z"],
        ["recent", "2026-12-01T00:00:00.000Z"],
      ].map(([id, createdAt]) =>
        env.DB.prepare(
          "INSERT INTO audit_events (id, user_id, event, created_at) VALUES (?1, NULL, 'login', ?2)"
        ).bind(id, createdAt)
      )
    );

    // Not on the hour: nothing is pruned.
    await worker.scheduled(
      createScheduledController({ scheduledTime: new Date("2026-12-17T10:01:00.000Z"), cron: "* * * * *" }),
      env as never
    );
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit_events").first<{ n: number }>())?.n).toBe(2);

    await worker.scheduled(
      createScheduledController({ scheduledTime: now, cron: "* * * * *" }),
      env as never
    );
    const { results } = await env.DB.prepare("SELECT id FROM audit_events").all<{ id: string }>();
    expect(results.map((row) => row.id)).toEqual(["recent"]);
    expect(await pruneAuditEvents(env.DB, now)).toBe(0);
  });
});

describe("detectPlatform / requestOrigin", () => {
  it("maps user agents to platforms", () => {
    expect(detectPlatform("okhttp/4.9.2")).toBe("android");
    expect(detectPlatform("Dalvik/2.1.0 (Linux; U; Android 16)")).toBe("android");
    expect(detectPlatform("Siso/1 CFNetwork/3860.600.12 Darwin/25.6.0")).toBe("ios");
    expect(
      detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159.0")
    ).toBe("web");
    expect(detectPlatform("Mozilla/5.0 (Linux; Android 14) Chrome/159.0 Mobile")).toBe("web");
    expect(detectPlatform(null)).toBe("unknown");
    expect(detectPlatform("curl/8.0")).toBe("unknown");
  });

  it("returns nulls when Cloudflare gives no location", () => {
    const origin = requestOrigin(new Request("http://localhost/"));
    expect(origin).toEqual({ country: null, city: null, platform: "unknown", network: null });
  });
});
