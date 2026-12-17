import { Hono } from "hono";
import { deleteNoteAssetObjects, pruneOrphanAssets } from "../lib/note-assets.ts";
import {
  MAX_NOTE_BODY_BYTES,
  type NoteFormat,
  readBoundedJson,
  validateNoteInput,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

export const MAX_NOTES_PER_USER = 200;
const DEFAULT_TITLE = "Untitled";
const NOTE_COLUMNS = "id, title, content, format, created_at, updated_at";

type NoteRow = {
  id: string;
  title: string;
  content: string;
  format: NoteFormat;
  created_at: string;
  updated_at: string;
};

type NoteSummaryRow = Omit<NoteRow, "content"> & { preview: string };

function toNote(row: NoteRow) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    format: row.format,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSummary(row: NoteSummaryRow) {
  return {
    id: row.id,
    title: row.title,
    preview: row.preview,
    format: row.format,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const notesRoutes = new Hono<AppEnv>();

notesRoutes.use("*", noStoreMiddleware);
notesRoutes.use("*", requireAuth);

notesRoutes.get("/", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT id, title, preview, format, created_at, updated_at
       FROM notes WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT ?2`
  )
    .bind(user.id, MAX_NOTES_PER_USER)
    .all<NoteSummaryRow>();

  return c.json({ notes: results.map(toSummary) }, 200);
});

notesRoutes.post("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw, MAX_NOTE_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateNoteInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const countRow = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM notes WHERE user_id = ?1")
    .bind(user.id)
    .first<{ count: number }>();
  if ((countRow?.count ?? 0) >= MAX_NOTES_PER_USER) {
    return c.json({ error: `You can have at most ${MAX_NOTES_PER_USER} notes` }, 409);
  }

  const now = new Date().toISOString();
  const row: NoteRow = {
    id: crypto.randomUUID(),
    title: validated.title ?? DEFAULT_TITLE,
    content: validated.content ?? "",
    format: validated.format ?? "markdown",
    created_at: now,
    updated_at: now,
  };

  await c.env.DB.prepare(
    `INSERT INTO notes (id, user_id, title, content, format, preview, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`
  )
    .bind(
      row.id,
      user.id,
      row.title,
      row.content,
      row.format,
      validated.preview ?? "",
      row.created_at,
      row.updated_at
    )
    .run();

  return c.json({ note: toNote(row) }, 201);
});

notesRoutes.get("/:id", async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    `SELECT ${NOTE_COLUMNS} FROM notes WHERE id = ?1 AND user_id = ?2`
  )
    .bind(c.req.param("id"), user.id)
    .first<NoteRow>();

  if (!row) {
    return c.json({ error: "Note not found" }, 404);
  }
  return c.json({ note: toNote(row) }, 200);
});

notesRoutes.patch("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw, MAX_NOTE_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateNoteInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }
  if (validated.title === undefined && validated.content === undefined) {
    return c.json({ error: "Provide a title or content to update" }, 400);
  }

  const row = await c.env.DB.prepare(
    `UPDATE notes
        SET title = COALESCE(?3, title),
            content = COALESCE(?4, content),
            format = COALESCE(?5, format),
            preview = COALESCE(?6, preview),
            updated_at = ?7
      WHERE id = ?1 AND user_id = ?2
        -- An app that predates canvas_v2 opens such a note as raw text; never let it save
        -- that over the real document.
        AND NOT (format = 'canvas_v2' AND ?5 IS NOT NULL AND ?5 <> 'canvas_v2')
      RETURNING ${NOTE_COLUMNS}`
  )
    .bind(
      c.req.param("id"),
      user.id,
      validated.title ?? null,
      validated.content ?? null,
      validated.format ?? null,
      validated.preview ?? null,
      new Date().toISOString()
    )
    .first<NoteRow>();

  if (!row) {
    const exists = await c.env.DB.prepare("SELECT 1 FROM notes WHERE id = ?1 AND user_id = ?2")
      .bind(c.req.param("id"), user.id)
      .first();
    if (exists) {
      return c.json(
        { error: "This note was saved by a newer version of the app. Update the app to edit it" },
        409
      );
    }
    return c.json({ error: "Note not found" }, 404);
  }

  // Images the saved document no longer lists (deleted, or pruned after an undo window).
  if (validated.format === "canvas_v2" && validated.assetIds) {
    await pruneOrphanAssets(c.env.DB, c.env.NOTE_FILES, row.id, validated.assetIds);
  }
  return c.json({ note: toNote(row) }, 200);
});

notesRoutes.delete("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  // Rows go with the note (ON DELETE CASCADE); the R2 objects must be removed first.
  await deleteNoteAssetObjects(c.env.DB, c.env.NOTE_FILES, c.req.param("id"), user.id);
  const result = await c.env.DB.prepare("DELETE FROM notes WHERE id = ?1 AND user_id = ?2")
    .bind(c.req.param("id"), user.id)
    .run();

  if (result.meta.changes === 0) {
    return c.json({ error: "Note not found" }, 404);
  }
  return c.body(null, 204);
});
