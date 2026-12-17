/**
 * Photos inside notes. The picture is first stored on the device and uploaded later by a
 * persistent queue (`asset-sync.ts`), so leaving a note, losing the connection or closing the
 * app never loses one. The note document lists every photo in `assets`, and a page points at one
 * with a whole line `![photo](siso-asset://<id>)` (see `sketch-blocks.ts`). The bytes live in
 * the private R2 bucket behind `/api/v1/notes/:id/assets/:assetId` (`docs/note-images.md`).
 */

export interface AssetRef {
  id: string;
  kind: 'image';
  mime: string;
  bytes: number;
  width: number;
  height: number;
}

/** A photo waiting to be uploaded; kept on disk (`asset-store`) until the server has it. */
export interface UploadEntry {
  assetId: string;
  noteId: string;
  /** The account that picked it; only that account's session uploads it. */
  userId: string;
  mime: string;
  width: number;
  height: number;
  /** Failed tries so far; drives the retry back-off. */
  attempts: number;
  /** Epoch ms: do not try again before this. */
  nextAttemptAt: number;
  /** Set when the server refused the photo for good (too big, wrong type); no more retries. */
  failed?: string;
}

export type AssetStatus = 'pending' | 'failed' | 'synced';

export const MAX_ASSETS = 100;
/** The longest side of a stored photo, in pixels. */
export const MAX_IMAGE_EDGE = 2048;
export const IMAGE_QUALITY = 0.82;
/** Matches the server limit (`MAX_ASSET_BYTES`). */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

/** A random URL-safe id of 20+ characters (the server accepts 16–64). */
export function newAssetId(): string {
  const random = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return `${Date.now().toString(36)}${random()}${random()}${random()}`;
}

export function assetPath(noteId: string, assetId: string): string {
  return `/api/v1/notes/${encodeURIComponent(noteId)}/assets/${encodeURIComponent(assetId)}`;
}

/** Backs off 10 s, 20 s, 40 s … up to 15 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(15 * 60_000, 10_000 * 2 ** Math.max(0, attempts - 1));
}

/** Fits `width` x `height` inside `edge` on the longest side, never enlarging. */
export function fitWithin(width: number, height: number, edge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= edge) {
    return { width, height };
  }
  const scale = edge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
