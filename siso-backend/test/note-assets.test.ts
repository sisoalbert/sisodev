import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const BASE = "http://localhost/api/v1";
const PASSWORD = "StrongPassword123!";

// Only the magic bytes matter to the server.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 2, 3]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const ASSET_A = "a1b2c3d4e5f60718";
const ASSET_B = "b1b2c3d4e5f60718";

let ipCounter = 0;

async function register(email: string): Promise<string> {
  ipCounter += 1;
  const res = await SELF.fetch(`${BASE}/auth/register`, {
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

async function createNote(token: string): Promise<string> {
  const res = await SELF.fetch(`${BASE}/notes`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "photos" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { note: { id: string } }).note.id;
}

function putAsset(
  token: string | null,
  noteId: string,
  assetId: string,
  body: Uint8Array | undefined = JPEG,
  query = "?width=640&height=480"
) {
  return SELF.fetch(`${BASE}/notes/${noteId}/assets/${assetId}${query}`, {
    method: "PUT",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/octet-stream",
    },
    body,
  });
}

function getAsset(token: string | null, noteId: string, assetId: string) {
  return SELF.fetch(`${BASE}/notes/${noteId}/assets/${assetId}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

function assetEntry(id: string) {
  return { id, kind: "image", mime: "image/jpeg", bytes: 1200, width: 640, height: 480 };
}

function canvasWithAssets(ids: string[]) {
  return JSON.stringify({
    version: 2,
    insertDefault: "bottom",
    pages: [{ id: "p0", text: "", markdown: "", strokes: [] }],
    assets: Object.fromEntries(ids.map((id) => [id, assetEntry(id)])),
  });
}

function saveCanvas(token: string, noteId: string, ids: string[]) {
  return SELF.fetch(`${BASE}/notes/${noteId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ content: canvasWithAssets(ids), format: "canvas_v2" }),
  });
}

async function objectCount(): Promise<number> {
  return (await env.NOTE_FILES.list()).objects.length;
}

describe("note images", () => {
  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM note_assets"),
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
    const { objects } = await env.NOTE_FILES.list();
    await Promise.all(objects.map((object) => env.NOTE_FILES.delete(object.key)));
  });

  it("requires authentication", async () => {
    const token = await register("img-auth@example.com");
    const noteId = await createNote(token);
    expect((await putAsset(null, noteId, ASSET_A)).status).toBe(401);
    expect((await getAsset(null, noteId, ASSET_A)).status).toBe(401);
  });

  it("stores an image privately and serves it back to the owner", async () => {
    const token = await register("img-roundtrip@example.com");
    const noteId = await createNote(token);

    const res = await putAsset(token, noteId, ASSET_A, JPEG);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { asset: unknown }).asset).toEqual({
      id: ASSET_A,
      kind: "image",
      mime: "image/jpeg",
      bytes: JPEG.byteLength,
      width: 640,
      height: 480,
    });
    expect(await objectCount()).toBe(1);

    const read = await getAsset(token, noteId, ASSET_A);
    expect(read.status).toBe(200);
    expect(read.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(JPEG);
  });

  it("is idempotent: a retried upload does not store a second copy", async () => {
    const token = await register("img-retry@example.com");
    const noteId = await createNote(token);

    expect((await putAsset(token, noteId, ASSET_A)).status).toBe(201);
    const retry = await putAsset(token, noteId, ASSET_A);
    expect(retry.status).toBe(200);
    expect(await objectCount()).toBe(1);
  });

  it("detects the format from the bytes, not the header", async () => {
    const token = await register("img-type@example.com");
    const noteId = await createNote(token);

    const png = await putAsset(token, noteId, ASSET_A, PNG);
    expect(png.status).toBe(201);
    expect(((await png.json()) as { asset: { mime: string } }).asset.mime).toBe("image/png");

    const text = await putAsset(token, noteId, ASSET_B, new TextEncoder().encode("<svg></svg>"));
    expect(text.status).toBe(400);
  });

  it("validates the asset id and dimensions, and bounds the size", async () => {
    const token = await register("img-validate@example.com");
    const noteId = await createNote(token);

    expect((await putAsset(token, noteId, "short")).status).toBe(400);
    expect((await putAsset(token, noteId, ASSET_A, JPEG, "")).status).toBe(400);
    expect((await putAsset(token, noteId, ASSET_A, JPEG, "?width=0&height=10")).status).toBe(400);
    expect((await putAsset(token, noteId, ASSET_A, JPEG, "?width=99999&height=10")).status).toBe(400);

    const big = new Uint8Array(6 * 1024 * 1024 + 1);
    big.set(JPEG);
    expect((await putAsset(token, noteId, ASSET_A, big)).status).toBe(413);
    expect(await objectCount()).toBe(0);
  });

  it("never lets another user read, write or reuse an image", async () => {
    const owner = await register("img-owner@example.com");
    const other = await register("img-other@example.com");
    const ownerNote = await createNote(owner);
    const otherNote = await createNote(other);
    expect((await putAsset(owner, ownerNote, ASSET_A)).status).toBe(201);

    expect((await getAsset(other, ownerNote, ASSET_A)).status).toBe(404);
    expect((await getAsset(other, otherNote, ASSET_A)).status).toBe(404);
    expect((await putAsset(other, ownerNote, ASSET_B)).status).toBe(404);
    // The same id cannot be claimed from another note either.
    expect((await putAsset(other, otherNote, ASSET_A)).status).toBe(409);
  });

  it("returns 404 for a note that does not exist", async () => {
    const token = await register("img-missing@example.com");
    expect((await putAsset(token, "no-such-note", ASSET_A)).status).toBe(404);
  });

  it("deletes the images when the note is deleted", async () => {
    const token = await register("img-note-delete@example.com");
    const noteId = await createNote(token);
    await putAsset(token, noteId, ASSET_A);
    await putAsset(token, noteId, ASSET_B, PNG);
    expect(await objectCount()).toBe(2);

    const res = await SELF.fetch(`${BASE}/notes/${noteId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(204);
    expect(await objectCount()).toBe(0);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS count FROM note_assets").first<{ count: number }>();
    expect(rows?.count).toBe(0);
  });

  it("does not delete someone else's images when they delete a note id they do not own", async () => {
    const owner = await register("img-guard-owner@example.com");
    const other = await register("img-guard-other@example.com");
    const noteId = await createNote(owner);
    await putAsset(owner, noteId, ASSET_A);

    const res = await SELF.fetch(`${BASE}/notes/${noteId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${other}` },
    });
    expect(res.status).toBe(404);
    expect(await objectCount()).toBe(1);
  });

  it("deletes the images when the account is deleted", async () => {
    const token = await register("img-account-delete@example.com");
    const noteId = await createNote(token);
    await putAsset(token, noteId, ASSET_A);

    const res = await SELF.fetch(`${BASE}/auth/me`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);
    expect(await objectCount()).toBe(0);
  });

  it("prunes images the saved document no longer lists, but only old ones", async () => {
    const token = await register("img-prune@example.com");
    const noteId = await createNote(token);
    await putAsset(token, noteId, ASSET_A);
    await putAsset(token, noteId, ASSET_B);

    // Both are fresh: a save that lists neither must not delete them (upload may race the save).
    expect((await saveCanvas(token, noteId, [])).status).toBe(200);
    expect(await objectCount()).toBe(2);

    // Once old enough, the unlisted one goes and the listed one stays.
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await env.DB.prepare("UPDATE note_assets SET created_at = ?1").bind(old).run();
    expect((await saveCanvas(token, noteId, [ASSET_A])).status).toBe(200);
    expect(await objectCount()).toBe(1);
    expect((await getAsset(token, noteId, ASSET_A)).status).toBe(200);
    expect((await getAsset(token, noteId, ASSET_B)).status).toBe(404);
  });

  it("validates the assets map of a canvas_v2 document", async () => {
    const token = await register("img-canvas@example.com");
    const noteId = await createNote(token);
    expect((await saveCanvas(token, noteId, [ASSET_A, ASSET_B])).status).toBe(200);

    const bad = async (assets: unknown) => {
      const doc = JSON.stringify({
        version: 2,
        insertDefault: "bottom",
        pages: [{ id: "p0", text: "", strokes: [] }],
        assets,
      });
      return SELF.fetch(`${BASE}/notes/${noteId}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ content: doc, format: "canvas_v2" }),
      });
    };
    expect((await bad([])).status).toBe(400);
    expect((await bad({ [ASSET_A]: { ...assetEntry(ASSET_A), id: ASSET_B } })).status).toBe(400);
    expect((await bad({ [ASSET_A]: { ...assetEntry(ASSET_A), mime: "image/svg+xml" } })).status).toBe(400);
    expect((await bad({ [ASSET_A]: { ...assetEntry(ASSET_A), width: 0 } })).status).toBe(400);
    expect((await bad({ short: assetEntry("short") })).status).toBe(400);
  });
});
