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
});
