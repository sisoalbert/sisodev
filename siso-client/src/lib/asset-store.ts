/**
 * On-device storage for note photos (native: files in the app's document folder, which the
 * system never clears). A photo is copied here the moment it is picked and stays after it is
 * uploaded, so the editor shows it instantly and offline. The upload queue is a small JSON file
 * next to the photos. The web version (`asset-store.web.ts`) has the same functions on top of
 * IndexedDB.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';

import type { UploadEntry } from '@/lib/note-assets';

const folder = () => new Directory(Paths.document, 'note-images');

function ensureFolder(): Directory {
  const directory = folder();
  if (!directory.exists) {
    directory.create({ intermediates: true, idempotent: true });
  }
  return directory;
}

const photoFile = (id: string) => new File(folder(), id);
const queueFile = () => new File(folder(), 'upload-queue.json');

/** Copies a picked photo into durable storage. Returns its size in bytes. */
export async function importImage(id: string, sourceUri: string): Promise<number> {
  ensureFolder();
  const target = photoFile(id);
  await new File(sourceUri).copy(target, { overwrite: true });
  return target.size;
}

/** A URI the image component can show, or `null` when the photo is not on this device. */
export async function localUri(id: string): Promise<string | null> {
  const file = photoFile(id);
  return file.exists ? file.uri : null;
}

/** Stores a photo downloaded from the server so it opens offline next time. */
export async function saveDownloaded(id: string, bytes: Uint8Array): Promise<void> {
  ensureFolder();
  const file = photoFile(id);
  file.create({ overwrite: true, intermediates: true });
  file.write(bytes);
}

export type UploadResult = { status: number; error?: string } | null;

/** Sends the stored photo with `PUT`. `null` means the local copy is gone. Throws when offline. */
export async function uploadLocal(
  id: string,
  url: string,
  headers: Record<string, string>
): Promise<UploadResult> {
  const file = photoFile(id);
  if (!file.exists) {
    return null;
  }
  const response = await expoFetch(url, { method: 'PUT', headers, body: file });
  if (response.ok) {
    return { status: response.status };
  }
  let error: string | undefined;
  try {
    const body = (await response.json()) as { error?: unknown };
    error = typeof body.error === 'string' ? body.error : undefined;
  } catch {
    // not JSON
  }
  return { status: response.status, error };
}

export async function loadQueue(): Promise<UploadEntry[]> {
  try {
    const file = queueFile();
    if (!file.exists) {
      return [];
    }
    const parsed: unknown = JSON.parse(await file.text());
    return Array.isArray(parsed) ? (parsed as UploadEntry[]) : [];
  } catch {
    return [];
  }
}

export async function saveQueue(entries: readonly UploadEntry[]): Promise<void> {
  ensureFolder();
  const file = queueFile();
  file.create({ overwrite: true, intermediates: true });
  file.write(JSON.stringify(entries));
}
