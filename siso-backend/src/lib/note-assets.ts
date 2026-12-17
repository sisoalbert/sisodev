import { MAX_ASSET_DIMENSION } from "./canvas.ts";

/** Per-user ceilings for note images (the free plan's R2 allowance is far larger). */
export const MAX_USER_ASSET_BYTES = 500 * 1024 * 1024;
export const MAX_NOTE_ASSET_COUNT = 100;
/**
 * Images the note document no longer lists are deleted on the next save, but only once they are
 * this old, so a photo whose upload finished before the save that references it is never lost.
 */
export const ORPHAN_ASSET_GRACE_MS = 60 * 60 * 1000;

export type NoteAssetRow = {
  id: string;
  note_id: string;
  user_id: string;
  r2_key: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  created_at: string;
};

export function noteAssetKey(userId: string, noteId: string, assetId: string): string {
  return `notes/${userId}/${noteId}/${assetId}`;
}

/** The public shape of an asset (the same fields a canvas_v2 document stores in `assets`). */
export function toAsset(row: NoteAssetRow) {
  return {
    id: row.id,
    kind: "image" as const,
    mime: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
  };
}

/** Parses a pixel dimension query value; `null` when it is missing or out of range. */
export function parseDimension(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,5}$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return parsed >= 1 && parsed <= MAX_ASSET_DIMENSION ? parsed : null;
}

/** Deletes R2 objects, never throwing: a leftover object is harmless, a failed request is not. */
export async function deleteAssetObjects(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let start = 0; start < keys.length; start += 1000) {
    try {
      await bucket.delete(keys.slice(start, start + 1000));
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "note_asset_delete_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }
}

/** Deletes the R2 objects of one of a user's notes (the rows go with the note, by cascade). */
export async function deleteNoteAssetObjects(
  db: D1Database,
  bucket: R2Bucket,
  noteId: string,
  userId: string
): Promise<void> {
  const { results } = await db
    .prepare("SELECT r2_key FROM note_assets WHERE note_id = ?1 AND user_id = ?2")
    .bind(noteId, userId)
    .all<{ r2_key: string }>();
  await deleteAssetObjects(
    bucket,
    results.map((row) => row.r2_key)
  );
}

/**
 * After a canvas_v2 save: deletes the note's images that the saved document no longer lists and
 * that are older than the grace period.
 */
export async function pruneOrphanAssets(
  db: D1Database,
  bucket: R2Bucket,
  noteId: string,
  referencedIds: readonly string[]
): Promise<void> {
  const cutoff = new Date(Date.now() - ORPHAN_ASSET_GRACE_MS).toISOString();
  const { results } = await db
    .prepare("SELECT id, r2_key FROM note_assets WHERE note_id = ?1 AND created_at < ?2")
    .bind(noteId, cutoff)
    .all<{ id: string; r2_key: string }>();
  const referenced = new Set(referencedIds);
  const orphans = results.filter((row) => !referenced.has(row.id));
  if (orphans.length === 0) {
    return;
  }
  await db.batch(
    orphans.map((row) => db.prepare("DELETE FROM note_assets WHERE id = ?1").bind(row.id))
  );
  await deleteAssetObjects(
    bucket,
    orphans.map((row) => row.r2_key)
  );
}
