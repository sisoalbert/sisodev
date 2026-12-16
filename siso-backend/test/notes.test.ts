import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const AUTH = "http://localhost/api/v1/auth";
const NOTES = "http://localhost/api/v1/notes";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<string> {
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
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

function call(token: string | null, path: string, method = "GET", body?: unknown) {
  return SELF.fetch(`${NOTES}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

type Note = { id: string; title: string; content: string; format: string; updatedAt: string };
type Summary = { id: string; title: string; preview: string; format: string };

function canvasDoc(pages: Array<{ text: string; strokes?: unknown[] }>) {
  return JSON.stringify({
    version: 1,
    insertDefault: "bottom",
    pages: pages.map((page, index) => ({ id: `p${index}`, text: page.text, strokes: page.strokes ?? [] })),
  });
}

const STROKE = {
  id: "s1",
  color: "#111111",
  width: 3,
  points: [
    [10, 20, 0.5],
    [30, 40, 0.6],
  ],
};

const VLQ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The client's `canvas_v2` point encoding (siso-client/src/lib/ink-encoding.ts). */
function encodeV2Points(points: Array<[number, number, number]>): string {
  let out = "";
  let prev = [0, 0, 0];
  for (const [x, y, p] of points) {
    const next = [x, y, Math.round(p * 100)];
    for (let i = 0; i < 3; i += 1) {
      const delta = next[i] - prev[i];
      let vlq = delta < 0 ? (-delta << 1) | 1 : delta << 1;
      do {
        let digit = vlq & 31;
        vlq >>>= 5;
        if (vlq > 0) digit |= 32;
        out += VLQ[digit];
      } while (vlq > 0);
    }
    prev = next;
  }
  return out;
}

const V2_STROKE = {
  id: "s1",
  tool: "pen",
  color: "#111111",
  width: 3.5,
  points: encodeV2Points([
    [10, 20, 0.5],
    [30, 40, 0.62],
  ]),
};

function canvasV2Doc(
  pages: Array<{ text: string; markdown?: unknown; strokes?: unknown[] }>,
  version = 2,
  inks?: unknown
) {
  return JSON.stringify({
    version,
    insertDefault: "top",
    pages: pages.map((page, index) => ({
      id: `p${index}`,
      text: page.text,
      ...(page.markdown === undefined ? {} : { markdown: page.markdown }),
      strokes: page.strokes ?? [],
    })),
    ...(inks === undefined ? {} : { inks }),
  });
}

describe("notes", () => {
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

  it("requires authentication", async () => {
    expect((await call(null, "")).status).toBe(401);
    expect((await call(null, "", "POST", { title: "x" })).status).toBe(401);
    expect((await call("not-a-real-token", "/abc")).status).toBe(401);
  });

  it("creates, lists, reads, updates and deletes a note", async () => {
    const token = await register("notes-a@example.com");

    const created = await call(token, "", "POST", { title: "  Groceries  ", content: "- milk" });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: Note };
    expect(note.title).toBe("Groceries");
    expect(note.content).toBe("- milk");

    const list = (await (await call(token, "")).json()) as {
      notes: { id: string; title: string; preview: string }[];
    };
    expect(list.notes).toHaveLength(1);
    expect(list.notes[0]).toMatchObject({ id: note.id, title: "Groceries", preview: "- milk" });
    expect(list.notes[0]).not.toHaveProperty("content");

    const read = (await (await call(token, `/${note.id}`)).json()) as { note: Note };
    expect(read.note.content).toBe("- milk");

    const patched = await call(token, `/${note.id}`, "PATCH", { content: "**bold** text" });
    expect(patched.status).toBe(200);
    const updated = ((await patched.json()) as { note: Note }).note;
    expect(updated.title).toBe("Groceries");
    expect(updated.content).toBe("**bold** text");

    expect((await call(token, `/${note.id}`, "DELETE")).status).toBe(204);
    expect((await call(token, `/${note.id}`)).status).toBe(404);
    expect(((await (await call(token, "")).json()) as { notes: unknown[] }).notes).toHaveLength(0);
  });

  it("defaults the title and orders by most recently updated", async () => {
    const token = await register("notes-order@example.com");
    const first = ((await (await call(token, "", "POST", {})).json()) as { note: Note }).note;
    expect(first.title).toBe("Untitled");
    expect(first.content).toBe("");
    const second = (
      (await (await call(token, "", "POST", { title: "Second" })).json()) as { note: Note }
    ).note;

    await new Promise((resolve) => setTimeout(resolve, 5));
    await call(token, `/${first.id}`, "PATCH", { content: "touched" });

    const list = (await (await call(token, "")).json()) as { notes: { id: string }[] };
    expect(list.notes.map((n) => n.id)).toEqual([first.id, second.id]);
  });

  it("never exposes another user's notes", async () => {
    const alice = await register("notes-alice@example.com");
    const bob = await register("notes-bob@example.com");
    const { note } = (await (await call(alice, "", "POST", { title: "Private" })).json()) as {
      note: Note;
    };

    expect(((await (await call(bob, "")).json()) as { notes: unknown[] }).notes).toHaveLength(0);
    expect((await call(bob, `/${note.id}`)).status).toBe(404);
    expect((await call(bob, `/${note.id}`, "PATCH", { title: "Hacked" })).status).toBe(404);
    expect((await call(bob, `/${note.id}`, "DELETE")).status).toBe(404);

    const still = (await (await call(alice, `/${note.id}`)).json()) as { note: Note };
    expect(still.note.title).toBe("Private");
  });

  it("validates input", async () => {
    const token = await register("notes-validate@example.com");
    expect((await call(token, "", "POST", { title: "   " })).status).toBe(400);
    expect((await call(token, "", "POST", { title: "x".repeat(121) })).status).toBe(400);
    expect((await call(token, "", "POST", { content: 5 })).status).toBe(400);
    expect((await call(token, "", "POST", { content: "x".repeat(250_001) })).status).toBe(400);

    const { note } = (await (await call(token, "", "POST", { title: "ok" })).json()) as {
      note: Note;
    };
    expect((await call(token, `/${note.id}`, "PATCH", {})).status).toBe(400);
    expect((await call(token, `/${note.id}`, "PATCH", { title: "" })).status).toBe(400);
    expect((await call(token, `/${note.id}`, "PATCH", { content: "" })).status).toBe(200);
  });

  it("accepts large note bodies but rejects oversized payloads", async () => {
    const token = await register("notes-size@example.com");
    const big = "a".repeat(250_000);
    expect((await call(token, "", "POST", { title: "big", content: big })).status).toBe(201);
    expect(
      (await call(token, "", "POST", { title: "huge", content: "a".repeat(1_100_000) })).status
    ).toBe(413);
  });

  it("deletes a user's notes when the account is deleted", async () => {
    const token = await register("notes-delete@example.com");
    await call(token, "", "POST", { title: "bye" });

    const res = await SELF.fetch(`${AUTH}/me`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(res.status).toBe(204);

    const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM notes").first<{ count: number }>();
    expect(row?.count).toBe(0);
  });

  it("stores canvas notes and lists a plain-text preview", async () => {
    const token = await register("notes-canvas@example.com");
    const content = canvasDoc([
      { text: "First page", strokes: [STROKE] },
      { text: "" },
      { text: "Third page" },
    ]);

    const created = await call(token, "", "POST", { title: "Sketch", content, format: "canvas_v1" });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: Note };
    expect(note.format).toBe("canvas_v1");
    expect(note.content).toBe(content);

    const read = (await (await call(token, `/${note.id}`)).json()) as { note: Note };
    expect(read.note.format).toBe("canvas_v1");

    const list = (await (await call(token, "")).json()) as { notes: Summary[] };
    expect(list.notes[0]).toMatchObject({ format: "canvas_v1", preview: "First page\nThird page" });
  });

  it("keeps markdown as the default format and switches format with content", async () => {
    const token = await register("notes-format@example.com");
    const { note } = (await (await call(token, "", "POST", { content: "# Hello" })).json()) as {
      note: Note;
    };
    expect(note.format).toBe("markdown");

    const toCanvas = await call(token, `/${note.id}`, "PATCH", {
      content: canvasDoc([{ text: "Converted" }]),
      format: "canvas_v1",
    });
    expect(((await toCanvas.json()) as { note: Note }).note.format).toBe("canvas_v1");

    // A title-only update keeps the canvas format.
    const renamed = await call(token, `/${note.id}`, "PATCH", { title: "Renamed" });
    expect(((await renamed.json()) as { note: Note }).note.format).toBe("canvas_v1");

    // Content without a format is Markdown, as older clients send it.
    const back = await call(token, `/${note.id}`, "PATCH", { content: "plain" });
    expect(((await back.json()) as { note: Note }).note.format).toBe("markdown");

    const list = (await (await call(token, "")).json()) as { notes: Summary[] };
    expect(list.notes[0]).toMatchObject({ format: "markdown", preview: "plain" });
  });

  it("rejects malformed canvas notes", async () => {
    const token = await register("notes-canvas-bad@example.com");
    const post = (content: string, format = "canvas_v1") =>
      call(token, "", "POST", { content, format });

    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ version: 2, insertDefault: "top", pages: [] }))).status).toBe(400);
    expect((await post(canvasDoc([]))).status).toBe(400);
    expect((await post(canvasDoc([{ text: "x", strokes: [{ ...STROKE, color: "red" }] }]))).status).toBe(400);
    expect((await post(canvasDoc([{ text: "x", strokes: [{ ...STROKE, points: [[1, 2]] }] }]))).status).toBe(400);
    expect((await post(canvasDoc([{ text: "ok" }]), "rtf")).status).toBe(400);
    expect((await call(token, "", "POST", { format: "canvas_v1" })).status).toBe(400);
  });

  it("stores canvas_v2 notes with pen types, shapes and encoded points", async () => {
    const token = await register("notes-v2@example.com");
    const content = canvasV2Doc([
      {
        text: "Ink page",
        strokes: [
          { ...V2_STROKE },
          { ...V2_STROKE, id: "s2", tool: "highlighter", color: "#FDE047", width: 20 },
          { ...V2_STROKE, id: "s3", shape: "rectangle", points: encodeV2Points([[0, 0, 0.5], [100, 0, 0.5], [100, 80, 0.5], [0, 80, 0.5], [0, 0, 0.5]]) },
        ],
      },
    ]);
    const created = await call(token, "", "POST", { title: "v2", content, format: "canvas_v2" });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: Note };
    expect(note.format).toBe("canvas_v2");
    expect(note.content).toBe(content);

    const list = (await (await call(token, "")).json()) as { notes: Summary[] };
    expect(list.notes[0]).toMatchObject({ format: "canvas_v2", preview: "Ink page" });
  });

  it("stores page markdown next to its plain text, and previews the plain text", async () => {
    const token = await register("notes-v2-md@example.com");
    const content = canvasV2Doc([{ text: "Title and bold", markdown: "# Title\n\nand **bold**" }]);
    const created = await call(token, "", "POST", { content, format: "canvas_v2" });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: Note };
    expect(note.content).toBe(content);
    const list = (await (await call(token, "")).json()) as { notes: Summary[] };
    expect(list.notes[0].preview).toBe("Title and bold");

    const post = (pages: Array<{ text: string; markdown?: unknown }>, version = 2, format = "canvas_v2") =>
      call(token, "", "POST", { content: canvasV2Doc(pages, version), format });
    expect((await post([{ text: "x", markdown: 5 }])).status).toBe(400);
    expect((await post([{ text: "x", markdown: "a".repeat(20_001) }])).status).toBe(400);
    expect((await post([{ text: "x", markdown: "a".repeat(20_000) }])).status).toBe(201);
    // canvas_v1 pages never had markdown.
    expect((await post([{ text: "x", markdown: "x" }], 1, "canvas_v1")).status).toBe(400);
  });

  it("stores sketch blocks next to the page that points at them", async () => {
    const token = await register("notes-v2-sketch@example.com");
    const inks = { k1: { id: "k1", height: 420, strokes: [{ ...V2_STROKE }] } };
    const pages = [{ text: "Before", markdown: "Before\n\n![sketch](siso-ink://k1)\n\n" }];
    const content = canvasV2Doc(pages, 2, inks);
    const created = await call(token, "", "POST", { content, format: "canvas_v2" });
    expect(created.status).toBe(201);
    const { note } = (await created.json()) as { note: Note };
    expect(note.content).toBe(content);
    const list = (await (await call(token, "")).json()) as { notes: Summary[] };
    expect(list.notes[0].preview).toBe("Before");

    const post = (value: unknown, version = 2, format = "canvas_v2") =>
      call(token, "", "POST", { content: canvasV2Doc(pages, version, value), format });
    expect((await post({})).status).toBe(201);
    expect((await post([])).status).toBe(400);
    expect((await post("x")).status).toBe(400);
    expect((await post({ k1: { id: "other", height: 420, strokes: [] } })).status).toBe(400);
    expect((await post({ k1: { id: "k1", height: 50, strokes: [] } })).status).toBe(400);
    expect((await post({ k1: { id: "k1", height: 6001, strokes: [] } })).status).toBe(400);
    expect((await post({ k1: { id: "k1", height: 420 } })).status).toBe(400);
    expect((await post({ k1: { id: "k1", height: 420, strokes: [{ ...V2_STROKE, color: "red" }] } })).status).toBe(400);
    expect((await post({ k1: { id: "k1", height: 420, strokes: [{ ...V2_STROKE, points: "!!" }] } })).status).toBe(400);
    // canvas_v1 has no sketch blocks.
    expect((await post(inks, 1, "canvas_v1")).status).toBe(400);

    const many = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`b${i}`, { id: `b${i}`, height: 200, strokes: [] }])
    );
    expect((await post(many)).status).toBe(400);
    expect((await post(Object.fromEntries(Object.entries(many).slice(0, 100)))).status).toBe(201);
  });

  it("rejects malformed canvas_v2 notes", async () => {
    const token = await register("notes-v2-bad@example.com");
    const post = (pages: Array<{ text: string; strokes?: unknown[] }>, version = 2) =>
      call(token, "", "POST", { content: canvasV2Doc(pages, version), format: "canvas_v2" });

    expect((await post([{ text: "ok" }])).status).toBe(201);
    expect((await post([{ text: "ok" }], 1)).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, tool: "crayon" }] }])).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, tool: undefined }] }])).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, shape: "star" }] }])).status).toBe(400);
    // v1-style point arrays, broken VLQ, a partial point and out-of-range pressure.
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, points: STROKE.points }] }])).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, points: "!!" }] }])).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, points: "AAg" }] }])).status).toBe(400);
    expect((await post([{ text: "x", strokes: [{ ...V2_STROKE, points: "AA" }] }])).status).toBe(400);
    expect(
      (await post([{ text: "x", strokes: [{ ...V2_STROKE, points: encodeV2Points([[1, 1, 2]]) }] }])).status
    ).toBe(400);
  });

  it("refuses to overwrite a canvas_v2 note with an older format", async () => {
    const token = await register("notes-v2-guard@example.com");
    const created = await call(token, "", "POST", {
      content: canvasV2Doc([{ text: "New ink", strokes: [V2_STROKE] }]),
      format: "canvas_v2",
    });
    const { note } = (await created.json()) as { note: Note };

    const asV1 = await call(token, `/${note.id}`, "PATCH", { content: canvasDoc([{ text: "{raw" }]), format: "canvas_v1" });
    expect(asV1.status).toBe(409);
    const asMarkdown = await call(token, `/${note.id}`, "PATCH", { content: "raw JSON as text" });
    expect(asMarkdown.status).toBe(409);

    // Renaming and saving as canvas_v2 still work; a missing note is still a 404.
    expect((await call(token, `/${note.id}`, "PATCH", { title: "Renamed" })).status).toBe(200);
    const v2 = await call(token, `/${note.id}`, "PATCH", {
      content: canvasV2Doc([{ text: "Edited" }]),
      format: "canvas_v2",
    });
    expect(v2.status).toBe(200);
    const stored = (await (await call(token, `/${note.id}`)).json()) as { note: Note };
    expect(stored.note).toMatchObject({ title: "Renamed", format: "canvas_v2" });
    expect((await call(token, "/missing-id", "PATCH", { content: "x" })).status).toBe(404);
  });
});
