import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const BASE = "http://localhost";
const AUTH = `${BASE}/api/v1/auth`;
const AVATAR = `${BASE}/api/v1/avatar`;
const PASSWORD = "StrongPassword123!";

// Only the magic bytes matter to the server.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
]);

type User = { id: string; avatarUrl: string | null };

let ipCounter = 0;

async function register(email: string): Promise<string> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `203.0.113.${ipCounter % 250}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

function call(token: string | null, method: string, body?: Uint8Array | string) {
  return SELF.fetch(AVATAR, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/octet-stream" } : {}),
    },
    body,
  });
}

async function upload(token: string, bytes: Uint8Array): Promise<User> {
  const res = await call(token, "PUT", bytes);
  expect(res.status).toBe(200);
  return ((await res.json()) as { user: User }).user;
}

async function me(token: string): Promise<User> {
  const res = await SELF.fetch(`${AUTH}/me`, { headers: { Authorization: `Bearer ${token}` } });
  return ((await res.json()) as { user: User }).user;
}

async function objectCount(): Promise<number> {
  return (await env.AVATARS.list({ prefix: "avatars/" })).objects.length;
}

describe("avatar", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
    const { objects } = await env.AVATARS.list();
    await Promise.all(objects.map((object) => env.AVATARS.delete(object.key)));
  });

  it("requires authentication to change the avatar", async () => {
    expect((await call(null, "PUT", JPEG)).status).toBe(401);
    expect((await call(null, "DELETE")).status).toBe(401);
  });

  it("starts with no avatar", async () => {
    const token = await register("avatar-none@example.com");
    expect((await me(token)).avatarUrl).toBeNull();
  });

  it.each([
    ["image/jpeg", "jpg", JPEG],
    ["image/png", "png", PNG],
    ["image/webp", "webp", WEBP],
  ])("stores a %s avatar and serves it publicly", async (contentType, extension, bytes) => {
    const token = await register(`avatar-${extension}@example.com`);
    const user = await upload(token, bytes);

    expect(user.avatarUrl).toMatch(
      new RegExp(`^http://localhost:5173/avatars/[0-9a-f]{32}\\.${extension}$`)
    );
    expect((await me(token)).avatarUrl).toBe(user.avatarUrl);

    // The assets host needs no credentials.
    const path = new URL(user.avatarUrl as string).pathname;
    const res = await SELF.fetch(`${BASE}${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(contentType);
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("replaces the avatar and deletes the previous object", async () => {
    const token = await register("avatar-replace@example.com");
    const first = await upload(token, JPEG);
    const second = await upload(token, PNG);

    expect(second.avatarUrl).not.toBe(first.avatarUrl);
    expect(await objectCount()).toBe(1);
    expect((await SELF.fetch(`${BASE}${new URL(first.avatarUrl as string).pathname}`)).status).toBe(
      404
    );
  });

  it("rejects files that are not images, ignoring the declared Content-Type", async () => {
    const token = await register("avatar-bad@example.com");
    const res = await call(token, "PUT", "<script>alert(1)</script>");
    expect(res.status).toBe(400);
    expect((await me(token)).avatarUrl).toBeNull();
    expect(await objectCount()).toBe(0);
  });

  it("rejects an empty body and an oversized body", async () => {
    const token = await register("avatar-size@example.com");
    expect((await call(token, "PUT", new Uint8Array(0))).status).toBe(400);

    const big = new Uint8Array(256 * 1024 + 1);
    big.set(JPEG);
    expect((await call(token, "PUT", big)).status).toBe(413);
  });

  it("removes the avatar, and removing twice is fine", async () => {
    const token = await register("avatar-delete@example.com");
    await upload(token, JPEG);

    const res = await call(token, "DELETE");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: User }).user.avatarUrl).toBeNull();
    expect((await me(token)).avatarUrl).toBeNull();
    expect(await objectCount()).toBe(0);
    expect((await call(token, "DELETE")).status).toBe(200);
  });

  it("only serves well-formed avatar keys", async () => {
    await env.AVATARS.put("secret.txt", "nope");
    expect((await SELF.fetch(`${BASE}/avatars/secret.txt`)).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/avatars/${"0".repeat(32)}.jpg`)).status).toBe(404);
  });

  it("deletes the stored photo when the account is deleted", async () => {
    const token = await register("avatar-account@example.com");
    await upload(token, JPEG);
    expect(await objectCount()).toBe(1);

    const res = await SELF.fetch(`${AUTH}/me`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);
    expect(await objectCount()).toBe(0);
  });
});
