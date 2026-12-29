# Photos in notes

Photos live inside a note's text flow, between the editors, like sketch blocks. The design goal: **adding a photo never depends on the connection or on staying in the note.** A photo is stored on the device first, then a persistent queue uploads it to a private R2 bucket in the background.

## Flow

1. **Insert > Photo** (note header). `lib/pick-note-image.ts` opens the system photo picker (no library permission is needed for images), shrinks the photo to at most 2048 px on the long side as a JPEG (quality 0.82, usually 50–500 KB), **copies it into the device's own storage**, and **adds it to the upload queue**, in that order. Only then does the block appear in the page.
2. The editor shows the on-device copy, so the photo is instant and works offline. A small chip on the photo says **Uploading…** while the queue holds it (and **Not uploaded** if the server refused it for good).
3. `lib/asset-sync.ts` uploads the queue one photo at a time. It runs from the root layout for as long as someone is signed in, whichever screen is open, so leaving the note, closing the app or losing the connection never drops a photo. It retries with back-off (10 s, 20 s, 40 s … up to 15 min) and also runs when the app comes to the foreground or the browser goes back online.
4. Another device that opens the note has no local copy: `lib/asset-image.ts` downloads the photo with the Bearer token once, stores it locally, and shows it from then on.

Uploads are **idempotent**: the client picks the asset id (`newAssetId()`, 20+ URL-safe characters), so a retry after a dropped response returns the stored asset instead of creating a second copy.

## Storage

| Where | Native | Web |
| --- | --- | --- |
| Photos | `Paths.document/note-images/<id>` (`expo-file-system`, never cleared by the system) | IndexedDB `siso-note-images` (Blobs) |
| Upload queue | `note-images/upload-queue.json` | `localStorage` key `siso_asset_queue` |

`lib/asset-store.ts` (native) and `lib/asset-store.web.ts` export the same functions. Native uploads send the stored `File` with `expo/fetch`.

A queue entry is bound to the account that picked the photo (`userId`), so a different account signing in on the same device never uploads it. `SessionProvider` keeps the last known user id (`siso_user_id`) so the queue also resumes when the app starts offline.

## Note document

`canvas_v2` has a note-level `assets` map next to `inks`:

```json
"assets": { "<id>": { "id": "<id>", "kind": "image", "mime": "image/jpeg", "bytes": 48213, "width": 2048, "height": 1365 } }
```

A page points at a photo with a whole Markdown line `![photo](siso-asset://<id>)`, split into its own block by `lib/sketch-blocks.ts` (the same segmentation as sketches). Photos no page points at are dropped on save; Delete keeps the entry in memory so undo brings the photo back. The server validates `assets` (at most 100, JPEG/PNG/WebP, 1–12000 px a side, id equal to its key) but does **not** require the bytes to exist yet, because the note save can arrive before the queued upload. Older apps ignore `assets` and show only the page text.

## Backend

- **Private bucket `siso-note-files`** (binding `NOTE_FILES`, `cloudflare.config.ts`). It also holds voice messages, under `voice/` (`docs/voice-messages.md`). It has no custom domain and r2.dev access is off. Never attach a public domain to it. Create it once with the CLI before the first deploy:

  ```bash
  cf r2 buckets create --name siso-note-files
  ```

- **Table `note_assets`** (`migrations/0011_note_assets.sql`): `id` (primary key), `note_id`, `user_id`, `r2_key`, `mime`, `bytes`, `width`, `height`, `created_at`. Rows go with the note and the user (`ON DELETE CASCADE`). The R2 key is `notes/<userId>/<noteId>/<assetId>`.
- **Routes** (`routes/note-assets.ts`, authenticated, cookie mutations also pass the CSRF origin check):
  - `PUT /api/v1/notes/:id/assets/:assetId?width=&height=`: raw image body, max 6 MB. The format comes from the magic bytes (JPEG, PNG, WebP), never from `Content-Type`. `201` with `{ asset }` on the first upload, `200` with the stored asset on a retry, `409` if the id belongs to another note or user, a note is full (100 photos) or `413` when the user's storage (500 MB) is full. Rate limited per user (`uploadNoteAssetUser`).
  - `GET /api/v1/notes/:id/assets/:assetId`: streams the image after checking that the note is the caller's. `404` otherwise.
- **Clean-up**: deleting a note or the account deletes the R2 objects. Saving a `canvas_v2` note deletes the note's photos that the saved document no longer lists and that are **older than an hour** (so an upload that finished before the save that references it is never lost).
- **No signed URLs.** The proposal planned short-lived signed URLs, but the client always downloads through the authenticated route and keeps its own copy, which also makes the photo work offline. This needs no extra secret.

## Deleting a photo

Deleting is an ordinary, undoable edit; the server removes the bytes later.

1. **On the device**: tap the photo, then **Delete** (`ImageBlock`, `deleteImage` in `lib/canvas-note.ts`). This removes the `![photo](siso-asset://<id>)` line from the page's Markdown and merges the text above and below it. The photo's entry stays in the in-memory `assets` map, so **Undo** restores the block exactly as it was.
2. **On save**: `serializeDoc` drops every entry in `assets` that no page points at, so the saved document no longer lists the photo.
3. **On the server**: there is no delete-photo endpoint. After a `canvas_v2` save, `pruneOrphanAssets` (`siso-backend/src/lib/note-assets.ts`) deletes the R2 object and `note_assets` row of every photo of that note that the saved document does not list **and that is older than an hour**. A younger photo survives until a later save, so an upload that finished just before the save that references it is never lost.
4. **Whole note or account**: deleting the note (`DELETE /api/v1/notes/:id`) or the account removes all its photos immediately, R2 objects first, then the rows by cascade.

What this means in practice:

- The file is not gone the moment you tap Delete. It goes on the first save after it is an hour old. If the note is never saved again, it stays in R2 until the note is deleted.
- A photo deleted while its upload is still queued is still uploaded (the queue entry is not cancelled), becomes an orphan, and is cleaned up by a later save.
- The device's local copy, and the local copy on any other device that downloaded it, are not removed. Those devices stop showing it because no page points at it.

**Known gap (undo after pruning)**: delete a photo older than an hour, let the note save so the server prunes it, then undo in the same session. The photo reappears from the local copy, but nothing re-queues its upload, so another device shows "Photo unavailable". Fixing it needs either re-queuing the upload when undo brings a photo back, or an explicit delete route (which would also make removal immediate).

## Limits and known gaps

- A note that is edited **while offline and then closed** loses that edit (the existing save logic only retries while the note is open; it now retries every 5 s instead of waiting for the next edit). The photo file and its queue entry stay on the device, but the note no longer points at it. Persisting unsaved note documents locally would fix this for text, ink and photos together.
- The local copy of a deleted photo is not removed from the device, and the queue is not pruned when an account is deleted (see "Deleting a photo" for the undo-after-pruning gap).
- Photos are JPEG only after the shrink step; PNG transparency becomes white/black.
- PDF import and other attachments (proposal §4) are not built.

## Deploying

1. `cf r2 buckets create --name siso-note-files` (once).
2. `bun --cwd siso-backend db:migrate:remote` (applies `0011_note_assets.sql`).
3. `bun backend:deploy`, then the web client. Deploy the backend first: a client that uploads to a Worker without the routes gets `404 Not found`, which the queue treats as "try again later", not as a deleted note.
4. Native builds need a new binary because `expo-file-system` is now a direct dependency (it was already linked transitively); `app.json` is unchanged.
