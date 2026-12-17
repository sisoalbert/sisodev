import { Hono } from "hono";
import { ASSET_ID_REGEX, MAX_ASSET_BYTES } from "../lib/canvas.ts";
import { detectImageType } from "../lib/images.ts";
import {
  MAX_NOTE_ASSET_COUNT,
  MAX_USER_ASSET_BYTES,
  type NoteAssetRow,
  noteAssetKey,
  parseDimension,
  toAsset,
} from "../lib/note-assets.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import { readBoundedBytes } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

/**
 * Images inside notes (`/api/v1/notes/:id/assets/:assetId`). The bytes are in the private R2
 * bucket `NOTE_FILES`; nothing here is public, and every read checks that the note is the
 * caller's. The client picks the asset id, so `PUT` is idempotent: the app can retry an upload
 * after a dropped connection (or after being closed) without ever creating a second copy.
 */
export const noteAssetRoutes = new Hono<AppEnv>();

noteAssetRoutes.use("/:id/assets/*", noStoreMiddleware);
noteAssetRoutes.use("/:id/assets/*", requireAuth);

noteAssetRoutes.put("/:id/assets/:assetId", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const noteId = c.req.param("id");
  const assetId = c.req.param("assetId");

  if (!ASSET_ID_REGEX.test(assetId)) {
    return c.json({ error: "Invalid asset id" }, 400);
  }

  const note = await c.env.DB.prepare("SELECT 1 FROM notes WHERE id = ?1 AND user_id = ?2")
    .bind(noteId, user.id)
    .first();
  if (!note) {
    return c.json({ error: "Note not found" }, 404);
  }

  // A retry of an upload that already succeeded: answer with the stored asset.
  const existing = await c.env.DB.prepare("SELECT * FROM note_assets WHERE id = ?1")
    .bind(assetId)
    .first<NoteAssetRow>();
  if (existing) {
    if (existing.note_id !== noteId || existing.user_id !== user.id) {
      return c.json({ error: "Asset id already in use" }, 409);
    }
    return c.json({ asset: toAsset(existing) }, 200);
  }

  const width = parseDimension(c.req.query("width"));
  const height = parseDimension(c.req.query("height"));
  if (width === null || height === null) {
    return c.json({ error: "width and height are required (pixels)" }, 400);
  }

  const rateLimiter = new D1RateLimiter(c.env.DB);
  const limit = await rateLimiter.consume(
    `note-asset:user:${user.id}`,
    RATE_LIMITS.uploadNoteAssetUser.limit,
    RATE_LIMITS.uploadNoteAssetUser.windowSeconds
  );
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json({ error: "Too many uploads. Please try again later." }, 429);
  }

  const body = await readBoundedBytes(c.req.raw, MAX_ASSET_BYTES);
  if (!body.ok) {
    return c.json({ error: body.error }, body.status);
  }
  // The declared Content-Type is never trusted: the real format comes from the magic bytes.
  const mime = detectImageType(body.bytes);
  if (!mime) {
    return c.json({ error: "Image must be a JPEG, PNG or WebP" }, 400);
  }

  const usage = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(bytes), 0) AS total,
            COALESCE(SUM(CASE WHEN note_id = ?2 THEN 1 ELSE 0 END), 0) AS in_note
       FROM note_assets WHERE user_id = ?1`
  )
    .bind(user.id, noteId)
    .first<{ total: number; in_note: number }>();
  if ((usage?.in_note ?? 0) >= MAX_NOTE_ASSET_COUNT) {
    return c.json({ error: `A note can hold at most ${MAX_NOTE_ASSET_COUNT} images` }, 409);
  }
  if ((usage?.total ?? 0) + body.bytes.byteLength > MAX_USER_ASSET_BYTES) {
    return c.json({ error: "Your image storage is full" }, 413);
  }

  const key = noteAssetKey(user.id, noteId, assetId);
  await c.env.NOTE_FILES.put(key, body.bytes, { httpMetadata: { contentType: mime } });

  const row: NoteAssetRow = {
    id: assetId,
    note_id: noteId,
    user_id: user.id,
    r2_key: key,
    mime,
    bytes: body.bytes.byteLength,
    width,
    height,
    created_at: new Date().toISOString(),
  };
  await c.env.DB.prepare(
    `INSERT INTO note_assets (id, note_id, user_id, r2_key, mime, bytes, width, height, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
  )
    .bind(row.id, row.note_id, row.user_id, row.r2_key, row.mime, row.bytes, row.width, row.height, row.created_at)
    .run();

  return c.json({ asset: toAsset(row) }, 201);
});

noteAssetRoutes.get("/:id/assets/:assetId", async (c) => {
  const user = c.get("user");
  const row = await c.env.DB.prepare(
    "SELECT * FROM note_assets WHERE id = ?1 AND note_id = ?2 AND user_id = ?3"
  )
    .bind(c.req.param("assetId"), c.req.param("id"), user.id)
    .first<NoteAssetRow>();
  if (!row) {
    return c.json({ error: "Image not found" }, 404);
  }

  const object = await c.env.NOTE_FILES.get(row.r2_key);
  if (!object) {
    return c.json({ error: "Image not found" }, 404);
  }

  return c.body(object.body, 200, {
    "Content-Type": row.mime,
    "Content-Length": String(row.bytes),
    ETag: object.httpEtag,
  });
});
