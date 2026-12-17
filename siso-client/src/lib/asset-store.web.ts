/**
 * Web version of `asset-store.ts`: photos are Blobs in IndexedDB (they survive reloads and
 * closing the tab), the upload queue is small enough for localStorage.
 */
import type { UploadEntry } from '@/lib/note-assets';

const DATABASE = 'siso-note-images';
const STORE = 'photos';
const QUEUE_KEY = 'siso_asset_queue';

let database: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

async function request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const readBlob = (id: string) => request<Blob | undefined>('readonly', (store) => store.get(id));
const writeBlob = (id: string, blob: Blob) => request('readwrite', (store) => store.put(blob, id));

// One object URL per photo for the life of the page, so every view of it shares one decode.
const objectUrls = new Map<string, string>();

export async function importImage(id: string, sourceUri: string): Promise<number> {
  const blob = await (await fetch(sourceUri)).blob();
  await writeBlob(id, blob);
  return blob.size;
}

export async function localUri(id: string): Promise<string | null> {
  const cached = objectUrls.get(id);
  if (cached) {
    return cached;
  }
  const blob = await readBlob(id);
  if (!blob) {
    return null;
  }
  const url = URL.createObjectURL(blob);
  objectUrls.set(id, url);
  return url;
}

export async function saveDownloaded(id: string, bytes: Uint8Array, mime = 'image/jpeg'): Promise<void> {
  await writeBlob(id, new Blob([bytes as BlobPart], { type: mime }));
}

export type UploadResult = { status: number; error?: string } | null;

export async function uploadLocal(
  id: string,
  url: string,
  headers: Record<string, string>
): Promise<UploadResult> {
  const blob = await readBlob(id);
  if (!blob) {
    return null;
  }
  const response = await fetch(url, { method: 'PUT', headers, body: blob });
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
    const parsed: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]');
    return Array.isArray(parsed) ? (parsed as UploadEntry[]) : [];
  } catch {
    return [];
  }
}

export async function saveQueue(entries: readonly UploadEntry[]): Promise<void> {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(entries));
}
