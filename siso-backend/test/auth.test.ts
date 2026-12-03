import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../src/lib/crypto.ts";

const ALLOWED_ORIGIN = "http://localhost:8081";

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(setCookieHeader);
  return match ? match[1] : null;
}

describe("siso-backend auth API", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  it("serves GET /health with database check and security headers", async () => {
    const res = await SELF.fetch("http://localhost/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok" });
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });

  it("registers a user in Web cookie mode, normalizes email, hashes token in D1, and authenticates /me", async () => {
    const res = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.1",
      },
      body: JSON.stringify({
        email: "  Alice@Example.COM  ",
        password: "StrongPassword123!",
      }),
    });

    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const setCookie = res.headers.get("Set-Cookie");
    expect(setCookie).toContain("siso_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.sessionToken).toBeUndefined();
    const user = body.user as Record<string, unknown>;
    expect(user.email).toBe("alice@example.com");
    expect(user.emailVerified).toBe(false);
    expect(user.password_hash).toBeUndefined();

    // Verify D1 stores only the SHA-256 hash of the session token, never the raw token
    const rawToken = extractCookieValue(setCookie, "siso_session");
    expect(rawToken).toBeTruthy();
    const expectedHash = await sha256Hex(rawToken!);
    const sessionRow = await env.DB.prepare("SELECT token_hash FROM sessions LIMIT 1").first<{
      token_hash: string;
    }>();
    expect(sessionRow?.token_hash).toBe(expectedHash);
    expect(sessionRow?.token_hash).not.toBe(rawToken);

    // Authenticated /me with cookie
    const meRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Cookie: `siso_session=${rawToken}` },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { user: { email: string } };
    expect(meBody.user.email).toBe("alice@example.com");
  });

  it("rejects duplicate registration with 409 Conflict", async () => {
    const first = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.2",
      },
      body: JSON.stringify({ email: "dup@example.com", password: "StrongPassword123!" }),
    });
    expect(first.status).toBe(201);

    const second = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.2",
      },
      body: JSON.stringify({ email: "DUP@example.com", password: "AnotherPassword123!" }),
    });
    expect(second.status).toBe(409);
  });

  it("validates email, password length bounds, and oversized payloads", async () => {
    const shortPw = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.3" },
      body: JSON.stringify({ email: "valid@example.com", password: "short" }),
    });
    expect(shortPw.status).toBe(400);

    const longPw = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.4" },
      body: JSON.stringify({ email: "valid@example.com", password: "a".repeat(129) }),
    });
    expect(longPw.status).toBe(400);

    const badEmail = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.5" },
      body: JSON.stringify({ email: "not-an-email", password: "StrongPassword123!" }),
    });
    expect(badEmail.status).toBe(400);

    const oversized = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.6" },
      body: JSON.stringify({ email: "valid@example.com", password: "StrongPassword123!", pad: "x".repeat(5000) }),
    });
    expect(oversized.status).toBe(413);
  });

  it("supports Native Bearer token login, /me, and logout without Origin header", async () => {
    await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.10" },
      body: JSON.stringify({ email: "native@example.com", password: "StrongPassword123!" }),
    });

    const loginRes = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.10",
      },
      body: JSON.stringify({ email: "native@example.com", password: "StrongPassword123!" }),
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("Set-Cookie")).toBeNull();
    const loginBody = (await loginRes.json()) as {
      user: { email: string };
      sessionToken: string;
      expiresAt: string;
    };
    expect(loginBody.user.email).toBe("native@example.com");
    expect(loginBody.sessionToken).toBeTruthy();
    expect(loginBody.expiresAt).toBeTruthy();

    const meRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${loginBody.sessionToken}` },
    });
    expect(meRes.status).toBe(200);

    const logoutRes = await SELF.fetch("http://localhost/api/v1/auth/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${loginBody.sessionToken}` },
    });
    expect(logoutRes.status).toBe(204);

    const afterLogoutRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${loginBody.sessionToken}` },
    });
    expect(afterLogoutRes.status).toBe(401);
  });

  it("enforces CSRF Origin check for cookie-authenticated logout and revokes all sessions on logout-all", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.20" },
      body: JSON.stringify({ email: "csrf@example.com", password: "StrongPassword123!" }),
    });
    const cookieToken = extractCookieValue(regRes.headers.get("Set-Cookie"), "siso_session")!;

    // Create a second session via bearer login
    const secondLogin = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({ email: "csrf@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken: bearerToken } = (await secondLogin.json()) as { sessionToken: string };

    // Cookie logout without Origin must fail with 403
    const badOriginLogout = await SELF.fetch("http://localhost/api/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: `siso_session=${cookieToken}` },
    });
    expect(badOriginLogout.status).toBe(403);

    // Cookie logout-all with allowed Origin succeeds and invalidates BOTH sessions
    const logoutAllRes = await SELF.fetch("http://localhost/api/v1/auth/logout-all", {
      method: "POST",
      headers: {
        Cookie: `siso_session=${cookieToken}`,
        Origin: ALLOWED_ORIGIN,
      },
    });
    expect(logoutAllRes.status).toBe(204);
    expect(logoutAllRes.headers.get("Set-Cookie")).toContain("Max-Age=0");

    const meCookie = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Cookie: `siso_session=${cookieToken}` },
    });
    const meBearer = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    expect(meCookie.status).toBe(401);
    expect(meBearer.status).toBe(401);
  });

  it("rejects expired sessions and cleans them up from D1", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.30",
      },
      body: JSON.stringify({ email: "expired@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken } = (await regRes.json()) as { sessionToken: string };

    // Force-expire session in D1
    await env.DB.prepare("UPDATE sessions SET expires_at = ?1")
      .bind(new Date(Date.now() - 60_000).toISOString())
      .run();

    const meRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(meRes.status).toBe(401);

    const remaining = await env.DB.prepare("SELECT COUNT(*) as cnt FROM sessions").first<{
      cnt: number;
    }>();
    expect(remaining?.cnt).toBe(0);
  });

  it("rate-limits failed logins per email and resets counter after successful login", async () => {
    await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.40" },
      body: JSON.stringify({ email: "locked@example.com", password: "StrongPassword123!" }),
    });

    // 4 failed attempts -> 401
    for (let i = 0; i < 4; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": `198.51.100.${41 + i}` },
        body: JSON.stringify({ email: "locked@example.com", password: "WrongPassword!" }),
      });
      expect(res.status).toBe(401);
    }

    // Successful login on 5th attempt resets the email failure counter
    const okLogin = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.49" },
      body: JSON.stringify({ email: "locked@example.com", password: "StrongPassword123!" }),
    });
    expect(okLogin.status).toBe(200);

    // 5 consecutive failed attempts lock the email out
    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": `198.51.100.${50 + i}` },
        body: JSON.stringify({ email: "locked@example.com", password: "WrongPassword!" }),
      });
      expect(res.status).toBe(401);
    }

    // 6th attempt returns 429 Too Many Requests with Retry-After
    const lockedRes = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.60" },
      body: JSON.stringify({ email: "locked@example.com", password: "StrongPassword123!" }),
    });
    expect(lockedRes.status).toBe(429);
    expect(Number(lockedRes.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("rate-limits registrations per IP", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
        body: JSON.stringify({ email: `user${i}@example.com`, password: "StrongPassword123!" }),
      });
      expect(res.status).toBe(201);
    }

    const sixth = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify({ email: "user5@example.com", password: "StrongPassword123!" }),
    });
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("enforces CORS allowlist on preflight and regular requests", async () => {
    const allowedPreflight = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "OPTIONS",
      headers: { Origin: ALLOWED_ORIGIN },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED_ORIGIN);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(allowedPreflight.headers.get("Access-Control-Allow-Methods")).toContain("DELETE");

    const blockedPreflight = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" },
    });
    expect(blockedPreflight.status).toBe(204);
    expect(blockedPreflight.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("deletes the authenticated user and all sessions on DELETE /api/v1/auth/me (bearer mode)", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.70",
      },
      body: JSON.stringify({ email: "delete-me@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken } = (await regRes.json()) as { sessionToken: string };

    // Second session to verify all sessions are removed
    const secondLogin = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.70",
      },
      body: JSON.stringify({ email: "delete-me@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken: secondToken } = (await secondLogin.json()) as { sessionToken: string };

    // Unauthenticated delete must fail with 401
    const unauth = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(unauth.status).toBe(401);

    // Missing password returns 400
    const missingPw = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({}),
    });
    expect(missingPw.status).toBe(400);

    // Wrong password returns 401 and keeps user intact
    const wrongPw = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ password: "WrongPassword!" }),
    });
    expect(wrongPw.status).toBe(401);

    // Valid password deletes account and all sessions
    const deleteRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(deleteRes.status).toBe(204);

    // Both tokens are invalid and login fails
    expect(
      (
        await SELF.fetch("http://localhost/api/v1/auth/me", {
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await SELF.fetch("http://localhost/api/v1/auth/me", {
          headers: { Authorization: `Bearer ${secondToken}` },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await SELF.fetch("http://localhost/api/v1/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "198.51.100.70",
          },
          body: JSON.stringify({ email: "delete-me@example.com", password: "StrongPassword123!" }),
        })
      ).status
    ).toBe(401);

    const userCount = await env.DB.prepare("SELECT COUNT(*) as cnt FROM users").first<{ cnt: number }>();
    const sessionCount = await env.DB.prepare("SELECT COUNT(*) as cnt FROM sessions").first<{ cnt: number }>();
    expect(userCount?.cnt).toBe(0);
    expect(sessionCount?.cnt).toBe(0);
  });

  it("enforces CSRF and clears cookie on cookie-authenticated DELETE /api/v1/auth/me", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.71" },
      body: JSON.stringify({ email: "cookie-del@example.com", password: "StrongPassword123!" }),
    });
    const cookieToken = extractCookieValue(regRes.headers.get("Set-Cookie"), "siso_session")!;

    // Missing Origin must fail with 403
    const noOrigin = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Cookie: `siso_session=${cookieToken}`,
      },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(noOrigin.status).toBe(403);

    // Allowed Origin succeeds and clears cookie
    const okDelete = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Cookie: `siso_session=${cookieToken}`,
        Origin: ALLOWED_ORIGIN,
      },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(okDelete.status).toBe(204);
    expect(okDelete.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("rate-limits repeated wrong password attempts on DELETE /api/v1/auth/me", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.72",
      },
      body: JSON.stringify({ email: "ratelimit-del@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken } = (await regRes.json()) as { sessionToken: string };

    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch("http://localhost/api/v1/auth/me", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ password: "WrongPassword!" }),
      });
      expect(res.status).toBe(401);
    }

    const sixth = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ password: "StrongPassword123!" }),
    });
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});
