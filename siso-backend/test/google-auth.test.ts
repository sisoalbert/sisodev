import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearGoogleJwksCache, GOOGLE_JWKS_URL } from "../src/lib/google-oidc.ts";
import { latestCodeFor } from "./mock-resend.ts";

const ALLOWED_ORIGIN = "http://localhost:8081";
const TEST_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const TEST_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

type SigningKeyPair = {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JsonWebKey & { kid: string; alg: string; use: string };
};

let primaryKey: SigningKeyPair;
let rotatedKey: SigningKeyPair;
let servedJwks: Array<JsonWebKey & { kid: string; alg: string; use: string }> = [];
let jwksStatusOverride: number | null = null;
let jwksFetchCount = 0;
let avatarRequests: string[] = [];
let avatarResponder: ((url: string) => Response) | null = null;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function jsonToBase64Url(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function generateRsaKeyPair(kid: string): Promise<SigningKeyPair> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;

  const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: {
      ...exported,
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
}

async function signGoogleToken(
  claims: Record<string, unknown>,
  keyPair: SigningKeyPair = primaryKey
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: keyPair.kid };
  const payload = {
    iss: "https://accounts.google.com",
    aud: env.GOOGLE_WEB_CLIENT_ID,
    sub: "google-sub-123",
    email: "google.user@example.com",
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
    ...claims,
  };

  const signingInput = `${jsonToBase64Url(header)}.${jsonToBase64Url(payload)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

describe("siso-backend Google OIDC auth API", () => {
  let previousFetch: typeof fetch;

  beforeAll(async () => {
    primaryKey = await generateRsaKeyPair("test-kid-1");
    rotatedKey = await generateRsaKeyPair("test-kid-2");
  });

  beforeEach(async () => {
    clearGoogleJwksCache();
    servedJwks = [primaryKey.publicJwk];
    jwksStatusOverride = null;
    jwksFetchCount = 0;
    avatarRequests = [];
    avatarResponder = null;

    previousFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === GOOGLE_JWKS_URL) {
        jwksFetchCount += 1;
        if (jwksStatusOverride !== null) {
          return new Response("upstream error", { status: jwksStatusOverride });
        }
        return new Response(JSON.stringify({ keys: servedJwks }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
      if (url.startsWith("https://lh3.googleusercontent.com/") || url.startsWith("https://evil.example.com/")) {
        avatarRequests.push(url);
        if (avatarResponder) {
          return avatarResponder(url);
        }
        return new Response(TEST_JPEG, {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      return previousFetch(input, init);
    }) as typeof fetch;

    await env.DB.batch([
      env.DB.prepare("DELETE FROM oauth_identities"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
    const { objects } = await env.AVATARS.list();
    await Promise.all(objects.map((object) => env.AVATARS.delete(object.key)));
  });

  afterEach(() => {
    globalThis.fetch = previousFetch;
    clearGoogleJwksCache();
  });

  it("creates a verified passwordless user on first Google sign-in and reuses it on repeat sign-in", async () => {
    const idToken = await signGoogleToken({
      sub: "google-sub-new-1",
      email: "  Jane.Doe@Example.COM ",
    });

    const firstRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.10",
      },
      body: JSON.stringify({ idToken }),
    });

    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      user: {
        id: string;
        email: string;
        username: string;
        emailVerified: boolean;
        hasPassword: boolean;
      };
      sessionToken: string;
      expiresAt: string;
    };

    expect(firstBody.user.email).toBe("jane.doe@example.com");
    expect(firstBody.user.username).toBe("jane_doe");
    expect(firstBody.user.emailVerified).toBe(true);
    expect(firstBody.user.hasPassword).toBe(false);
    expect(firstBody.sessionToken).toBeTruthy();

    // Sign-up origin and the audit event are recorded for Google sign-ups too.
    const signup = await env.DB.prepare(
      "SELECT event, method FROM audit_events WHERE user_id = ?1"
    )
      .bind(firstBody.user.id)
      .all();
    expect(signup.results).toEqual([{ event: "signup", method: "google" }]);

    // /me reflects hasPassword: false
    const meRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${firstBody.sessionToken}` },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { user: { id: string; hasPassword: boolean } };
    expect(meBody.user.id).toBe(firstBody.user.id);
    expect(meBody.user.hasPassword).toBe(false);

    // Password login against a passwordless account fails cleanly with 401
    const pwLogin = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.10",
      },
      body: JSON.stringify({ email: "jane.doe@example.com", password: "oauth_only" }),
    });
    expect(pwLogin.status).toBe(401);

    // Second sign-in with the same Google sub (even if Google email changed) matches by sub -> 200
    const repeatToken = await signGoogleToken({
      sub: "google-sub-new-1",
      email: "jane.updated@example.com",
    });
    const secondRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.10",
      },
      body: JSON.stringify({ idToken: repeatToken }),
    });
    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get("Set-Cookie")).toContain("siso_session=");
    const secondBody = (await secondRes.json()) as { user: { id: string }; sessionToken?: string };
    expect(secondBody.user.id).toBe(firstBody.user.id);
    expect(secondBody.sessionToken).toBeUndefined();
    expect(jwksFetchCount).toBe(1); // JWKS cached across calls
  });

  it("auto-links an existing verified email/password account while keeping password login working", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.11",
      },
      body: JSON.stringify({ email: "verified@example.com", password: "StrongPassword123!" }),
    });
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as {
      user: { id: string };
      sessionToken: string;
    };

    const verifyCode = latestCodeFor("verified@example.com");
    const verifyRes = await SELF.fetch("http://localhost/api/v1/auth/verify-email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBody.sessionToken}`,
      },
      body: JSON.stringify({ code: verifyCode }),
    });
    expect(verifyRes.status).toBe(200);

    const googleToken = await signGoogleToken({
      sub: "google-sub-verified-link",
      email: "verified@example.com",
    });
    const googleRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.11",
      },
      body: JSON.stringify({ idToken: googleToken }),
    });
    expect(googleRes.status).toBe(200);
    const googleBody = (await googleRes.json()) as {
      user: { id: string; emailVerified: boolean; hasPassword: boolean };
    };
    expect(googleBody.user.id).toBe(regBody.user.id);
    expect(googleBody.user.emailVerified).toBe(true);
    expect(googleBody.user.hasPassword).toBe(true);

    // Password login still works after linking
    const pwRes = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.11",
      },
      body: JSON.stringify({ email: "verified@example.com", password: "StrongPassword123!" }),
    });
    expect(pwRes.status).toBe(200);
  });

  it("auto-links an unverified account, clears its untrusted password, and revokes prior sessions", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.12",
      },
      body: JSON.stringify({ email: "hijack@example.com", password: "AttackerPassword123!" }),
    });
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as {
      user: { id: string };
      sessionToken: string;
    };

    const googleToken = await signGoogleToken({
      sub: "google-sub-unverified-link",
      email: "hijack@example.com",
    });
    const googleRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.12",
      },
      body: JSON.stringify({ idToken: googleToken }),
    });
    expect(googleRes.status).toBe(200);
    const googleBody = (await googleRes.json()) as {
      user: { id: string; emailVerified: boolean; hasPassword: boolean };
    };
    expect(googleBody.user.id).toBe(regBody.user.id);
    expect(googleBody.user.emailVerified).toBe(true);
    expect(googleBody.user.hasPassword).toBe(false);

    // Pre-existing session from the unverified registration was revoked
    const oldSessionRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${regBody.sessionToken}` },
    });
    expect(oldSessionRes.status).toBe(401);

    // Pre-existing unverified password no longer logs in
    const attackerLogin = await SELF.fetch("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.12",
      },
      body: JSON.stringify({ email: "hijack@example.com", password: "AttackerPassword123!" }),
    });
    expect(attackerLogin.status).toBe(401);
  });

  it("rejects invalid, expired, unverified, wrong-audience, wrong-issuer, and tampered tokens", async () => {
    const cases: Array<{ name: string; token: string }> = [
      { name: "malformed", token: "not-a-jwt" },
      { name: "wrong-aud", token: await signGoogleToken({ aud: "other-client.apps.googleusercontent.com" }) },
      { name: "wrong-iss", token: await signGoogleToken({ iss: "https://evil.example.com" }) },
      { name: "expired", token: await signGoogleToken({ exp: Math.floor(Date.now() / 1000) - 120 }) },
      { name: "unverified-email", token: await signGoogleToken({ email_verified: false }) },
      {
        name: "tampered-signature",
        token: `${(await signGoogleToken({})).slice(0, -4)}AAAA`,
      },
    ];

    for (const tc of cases) {
      const res = await SELF.fetch("http://localhost/api/v1/auth/google", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.13",
        },
        body: JSON.stringify({ idToken: tc.token }),
      });
      expect(res.status, tc.name).toBe(401);
    }

    // Missing idToken -> 400
    const missing = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.14",
      },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);

    // Upstream JWKS outage -> 503
    clearGoogleJwksCache();
    jwksStatusOverride = 500;
    const outageRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.15",
      },
      body: JSON.stringify({ idToken: await signGoogleToken({}) }),
    });
    expect(outageRes.status).toBe(503);
  });

  it("supports deleting a passwordless Google account via fresh Google ID token confirmation", async () => {
    const idToken = await signGoogleToken({
      sub: "google-sub-delete-me",
      email: "delete-google@example.com",
    });
    const loginRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.16",
      },
      body: JSON.stringify({ idToken }),
    });
    expect(loginRes.status).toBe(201);
    const { sessionToken } = (await loginRes.json()) as { sessionToken: string };

    // Password confirmation is rejected for passwordless accounts
    const pwDelete = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ password: "anything" }),
    });
    expect(pwDelete.status).toBe(400);

    // Wrong Google account sub is rejected with 401
    const otherToken = await signGoogleToken({
      sub: "google-sub-someone-else",
      email: "other@example.com",
    });
    const wrongGoogleDelete = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ googleIdToken: otherToken }),
    });
    expect(wrongGoogleDelete.status).toBe(401);

    // Matching Google ID token deletes user, identities, and sessions
    const okDelete = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Origin: ALLOWED_ORIGIN,
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ googleIdToken: idToken }),
    });
    expect(okDelete.status).toBe(204);

    const remainingIdentities = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM oauth_identities").first<{
      cnt: number;
    }>();
    expect(remainingIdentities?.cnt).toBe(0);
  });

  it("handles rotated Google signing keys cleanly", async () => {
    // Rotate keys before verification
    servedJwks = [rotatedKey.publicJwk];
    const token = await signGoogleToken({ sub: "google-sub-rotated" }, rotatedKey);

    const res = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.17",
      },
      body: JSON.stringify({ idToken: token }),
    });
    expect(res.status).toBe(201);
  });

  it("imports Google profile photo into R2 on first sign-up, does not re-import after removal, and purges on account delete", async () => {
    const token = await signGoogleToken({
      sub: "google-sub-avatar-1",
      email: "photo@example.com",
      picture: "https://lh3.googleusercontent.com/a/test-photo=s96-c",
    });

    const firstRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.18",
      },
      body: JSON.stringify({ idToken: token }),
    });
    expect(firstRes.status).toBe(201);
    const firstBody = (await firstRes.json()) as {
      user: { id: string; avatarUrl: string | null };
      sessionToken: string;
    };

    expect(avatarRequests).toEqual(["https://lh3.googleusercontent.com/a/test-photo=s256-c"]);
    expect(firstBody.user.avatarUrl).toMatch(/^http:\/\/localhost:5173\/avatars\/[0-9a-f]{32}\.jpg$/);

    // Public asset route serves the imported bytes from R2
    const avatarPath = new URL(firstBody.user.avatarUrl!).pathname;
    const assetRes = await SELF.fetch(`http://localhost${avatarPath}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await assetRes.arrayBuffer())).toEqual(TEST_JPEG);

    // Trigger user-scoped rate limits to verify DELETE /me clears them
    const profileRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${firstBody.sessionToken}`,
      },
      body: JSON.stringify({ username: "photo_user" }),
    });
    expect(profileRes.status).toBe(200);

    // User removes their avatar -> signing in again should NOT re-import Google's photo
    const removeRes = await SELF.fetch("http://localhost/api/v1/avatar", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${firstBody.sessionToken}` },
    });
    expect(removeRes.status).toBe(200);

    avatarRequests = [];
    const secondRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.18",
      },
      body: JSON.stringify({ idToken: token }),
    });
    expect(secondRes.status).toBe(200);
    const secondBody = (await secondRes.json()) as {
      user: { avatarUrl: string | null };
      sessionToken: string;
    };
    expect(avatarRequests).toEqual([]);
    expect(secondBody.user.avatarUrl).toBeNull();

    // Upload a fresh avatar and delete the account -> both R2 object and user rate-limit rows are removed
    const uploadRes = await SELF.fetch("http://localhost/api/v1/avatar", {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        Authorization: `Bearer ${secondBody.sessionToken}`,
      },
      body: TEST_PNG,
    });
    expect(uploadRes.status).toBe(200);
    expect((await env.AVATARS.list({ prefix: "avatars/" })).objects.length).toBe(1);

    const deleteRes = await SELF.fetch("http://localhost/api/v1/auth/me", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secondBody.sessionToken}`,
      },
      body: JSON.stringify({ googleIdToken: token }),
    });
    expect(deleteRes.status).toBe(204);
    expect((await env.AVATARS.list({ prefix: "avatars/" })).objects.length).toBe(0);

    const userRateLimits = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM rate_limits WHERE key IN (?1, ?2)"
    )
      .bind(`profile:user:${firstBody.user.id}`, `avatar:user:${firstBody.user.id}`)
      .first<{ cnt: number }>();
    expect(userRateLimits?.cnt).toBe(0);
  });

  it("ignores non-Google avatar URLs (SSRF guard) and tolerates upstream avatar fetch failures", async () => {
    // Disallowed host must never be fetched
    const ssrfToken = await signGoogleToken({
      sub: "google-sub-ssrf",
      email: "ssrf@example.com",
      picture: "https://evil.example.com/steal.jpg",
    });
    const ssrfRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.19",
      },
      body: JSON.stringify({ idToken: ssrfToken }),
    });
    expect(ssrfRes.status).toBe(201);
    expect(avatarRequests).toEqual([]);
    const ssrfBody = (await ssrfRes.json()) as { user: { avatarUrl: string | null } };
    expect(ssrfBody.user.avatarUrl).toBeNull();

    // Upstream 500 on allowed Google host must not fail sign-in
    avatarResponder = () => new Response("error", { status: 500 });
    const failingToken = await signGoogleToken({
      sub: "google-sub-avatar-500",
      email: "avatar500@example.com",
      picture: "https://lh3.googleusercontent.com/a/broken=s96-c",
    });
    const failingRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.19",
      },
      body: JSON.stringify({ idToken: failingToken }),
    });
    expect(failingRes.status).toBe(201);
    const failingBody = (await failingRes.json()) as { user: { avatarUrl: string | null } };
    expect(failingBody.user.avatarUrl).toBeNull();
  });

  it("preserves an existing custom avatar when auto-linking a verified email/password account", async () => {
    const regRes = await SELF.fetch("http://localhost/api/v1/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({ email: "custom-pic@example.com", password: "StrongPassword123!" }),
    });
    const { sessionToken } = (await regRes.json()) as { sessionToken: string };

    const verifyCode = latestCodeFor("custom-pic@example.com");
    await SELF.fetch("http://localhost/api/v1/auth/verify-email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ code: verifyCode }),
    });

    const uploadRes = await SELF.fetch("http://localhost/api/v1/avatar", {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: TEST_PNG,
    });
    const { user: uploadedUser } = (await uploadRes.json()) as { user: { avatarUrl: string } };

    const linkToken = await signGoogleToken({
      sub: "google-sub-keep-avatar",
      email: "custom-pic@example.com",
      picture: "https://lh3.googleusercontent.com/a/google-pic=s96-c",
    });
    const linkRes = await SELF.fetch("http://localhost/api/v1/auth/google", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": "198.51.100.20",
      },
      body: JSON.stringify({ idToken: linkToken }),
    });
    expect(linkRes.status).toBe(200);
    const linkBody = (await linkRes.json()) as { user: { avatarUrl: string } };
    expect(linkBody.user.avatarUrl).toBe(uploadedUser.avatarUrl);
    expect(avatarRequests).toEqual([]);
  });
});
