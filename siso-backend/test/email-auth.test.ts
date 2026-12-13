import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { latestCodeFor, resendBehavior, sentEmails } from "./mock-resend.ts";

const BASE = "http://localhost/api/v1/auth";
const EMAIL = "alice@example.com";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  ipCounter += 1;
  return SELF.fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": `203.0.113.${ipCounter % 250}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

async function register(email = EMAIL): Promise<string> {
  const res = await post("/register", { email, password: PASSWORD }, { "X-Auth-Mode": "bearer" });
  expect(res.status).toBe(201);
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

function bearer(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function waitForEmails(count: number) {
  await vi.waitFor(() => expect(sentEmails.length).toBeGreaterThanOrEqual(count));
}

describe("email verification", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("sends a verification code on sign up through Resend", async () => {
    await register();

    expect(sentEmails).toHaveLength(1);
    const email = sentEmails[0];
    expect(email.to).toEqual([EMAIL]);
    expect(email.subject).toBe("Verify your Siso email");
    expect(email.from).toContain("<");
    expect(email.authorization).toBe("Bearer re_test_key");
    expect(email.text).toMatch(/\b\d{6}\b/);
    expect(email.html).toContain(latestCodeFor(EMAIL));
  });

  it("stores only a hash of the code", async () => {
    await register();
    const code = latestCodeFor(EMAIL);

    const row = await env.DB.prepare("SELECT code_hash FROM email_tokens").first<{
      code_hash: string;
    }>();
    expect(row?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.code_hash).not.toContain(code);
  });

  it("still registers the user when the email provider fails", async () => {
    resendBehavior.failWithStatus = 500;
    const token = await register();

    const me = await SELF.fetch(`${BASE}/me`, { headers: bearer(token) });
    expect(me.status).toBe(200);
  });

  it("verifies the email with the emailed code and rejects reuse", async () => {
    const token = await register();
    const code = latestCodeFor(EMAIL);

    const res = await post("/verify-email", { code }, bearer(token));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { emailVerified: boolean } }).user.emailVerified).toBe(
      true
    );

    const me = await SELF.fetch(`${BASE}/me`, { headers: bearer(token) });
    expect(((await me.json()) as { user: { emailVerified: boolean } }).user.emailVerified).toBe(
      true
    );

    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_tokens").first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it("rejects a wrong code and invalidates the code after too many attempts", async () => {
    const token = await register();
    const code = latestCodeFor(EMAIL);
    const wrong = code === "000000" ? "111111" : "000000";

    for (let i = 0; i < 5; i++) {
      const res = await post("/verify-email", { code: wrong }, bearer(token));
      expect(res.status).toBe(400);
    }

    // The correct code no longer works: the token burned after 5 wrong guesses.
    const res = await post("/verify-email", { code }, bearer(token));
    expect(res.status).toBe(400);
  });

  it("rejects an expired code", async () => {
    const token = await register();
    const code = latestCodeFor(EMAIL);
    await env.DB.prepare("UPDATE email_tokens SET expires_at = ?1")
      .bind(new Date(Date.now() - 1000).toISOString())
      .run();

    const res = await post("/verify-email", { code }, bearer(token));
    expect(res.status).toBe(400);
  });

  it("requires authentication and a well-formed code", async () => {
    const unauth = await post("/verify-email", { code: "123456" });
    expect(unauth.status).toBe(401);

    const token = await register();
    const bad = await post("/verify-email", { code: "12ab" }, bearer(token));
    expect(bad.status).toBe(400);
  });

  it("resends a new code that replaces the old one, with rate limiting", async () => {
    const token = await register();
    const firstCode = latestCodeFor(EMAIL);

    const resend = await post("/resend-verification", {}, bearer(token));
    expect(resend.status).toBe(204);
    expect(sentEmails).toHaveLength(2);
    const secondCode = latestCodeFor(EMAIL);

    if (secondCode !== firstCode) {
      const old = await post("/verify-email", { code: firstCode }, bearer(token));
      expect(old.status).toBe(400);
    }

    await post("/resend-verification", {}, bearer(token));
    await post("/resend-verification", {}, bearer(token));
    const limited = await post("/resend-verification", {}, bearer(token));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBeTruthy();
  });

  it("reports a 502 when resend fails and 409 when already verified", async () => {
    const token = await register();

    resendBehavior.failWithStatus = 500;
    const failed = await post("/resend-verification", {}, bearer(token));
    expect(failed.status).toBe(502);

    // A failed send still replaces the stored code, so request a fresh one before verifying.
    resendBehavior.failWithStatus = null;
    expect((await post("/resend-verification", {}, bearer(token))).status).toBe(204);
    expect((await post("/verify-email", { code: latestCodeFor(EMAIL) }, bearer(token))).status).toBe(
      200
    );
    const again = await post("/resend-verification", {}, bearer(token));
    expect(again.status).toBe(409);
  });
});

describe("forgot and reset password", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("emails a reset code for an existing account", async () => {
    await register();
    sentEmails.length = 0;

    const res = await post("/forgot-password", { email: "  Alice@Example.com " });
    expect(res.status).toBe(202);
    await waitForEmails(1);

    expect(sentEmails[0].to).toEqual([EMAIL]);
    expect(sentEmails[0].subject).toBe("Reset your Siso password");
    expect(sentEmails[0].text).toMatch(/\b\d{6}\b/);
  });

  it("gives the same response for unknown emails and sends nothing", async () => {
    await register();
    sentEmails.length = 0;

    const unknown = await post("/forgot-password", { email: "nobody@example.com" });
    const known = await post("/forgot-password", { email: EMAIL });
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual(await known.json());

    await waitForEmails(1);
    // Give any (unexpected) email for the unknown address time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toEqual([EMAIL]);
  });

  it("validates the email and rate limits per email", async () => {
    const invalid = await post("/forgot-password", { email: "not-an-email" });
    expect(invalid.status).toBe(400);

    for (let i = 0; i < 3; i++) {
      const res = await post("/forgot-password", { email: "nobody@example.com" });
      expect(res.status).toBe(202);
    }
    const limited = await post("/forgot-password", { email: "nobody@example.com" });
    expect(limited.status).toBe(429);
  });

  it("resets the password, revokes sessions and marks the email verified", async () => {
    const oldToken = await register();
    sentEmails.length = 0;

    await post("/forgot-password", { email: EMAIL });
    await waitForEmails(1);
    const code = latestCodeFor(EMAIL);

    const reset = await post("/reset-password", {
      email: EMAIL,
      code,
      newPassword: "BrandNewPassword456!",
    });
    expect(reset.status).toBe(204);

    const oldSession = await SELF.fetch(`${BASE}/me`, { headers: bearer(oldToken) });
    expect(oldSession.status).toBe(401);

    const oldLogin = await post("/login", { email: EMAIL, password: PASSWORD });
    expect(oldLogin.status).toBe(401);

    const newLogin = await post(
      "/login",
      { email: EMAIL, password: "BrandNewPassword456!" },
      { "X-Auth-Mode": "bearer" }
    );
    expect(newLogin.status).toBe(200);
    expect(
      ((await newLogin.json()) as { user: { emailVerified: boolean } }).user.emailVerified
    ).toBe(true);

    // The code is single use.
    const replay = await post("/reset-password", {
      email: EMAIL,
      code,
      newPassword: "AnotherPassword789!",
    });
    expect(replay.status).toBe(400);
  });

  it("rejects wrong codes and unknown emails identically, then locks out guessing", async () => {
    await register();
    await post("/forgot-password", { email: EMAIL });
    await waitForEmails(2);
    const code = latestCodeFor(EMAIL);
    const wrong = code === "000000" ? "111111" : "000000";

    const wrongCode = await post("/reset-password", {
      email: EMAIL,
      code: wrong,
      newPassword: "BrandNewPassword456!",
    });
    const unknown = await post("/reset-password", {
      email: "nobody@example.com",
      code: wrong,
      newPassword: "BrandNewPassword456!",
    });
    expect(wrongCode.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(await wrongCode.json()).toEqual(await unknown.json());

    // 5 failures per email are allowed (one already used above), then guessing is locked out.
    for (let i = 0; i < 4; i++) {
      await post("/reset-password", { email: EMAIL, code: wrong, newPassword: "BrandNewPassword456!" });
    }
    const locked = await post("/reset-password", {
      email: EMAIL,
      code,
      newPassword: "BrandNewPassword456!",
    });
    expect(locked.status).toBe(429);
  });

  it("validates the new password", async () => {
    const res = await post("/reset-password", {
      email: EMAIL,
      code: "123456",
      newPassword: "short",
    });
    expect(res.status).toBe(400);
  });

  it("deletes outstanding codes when the account is deleted", async () => {
    const token = await register();
    const res = await SELF.fetch(`${BASE}/me`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", ...bearer(token) },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);

    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_tokens").first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});
