/**
 * The upload queue for note photos. A photo is stored on the device first (`asset-store`) and
 * queued here; this module uploads the queue one photo at a time and keeps it on disk, so a
 * photo is never lost by leaving the note, losing the connection or closing the app. Uploads
 * are idempotent on the server (the client picks the asset id), so a retry after a dropped
 * response is safe.
 *
 * Triggers: a photo is queued, the app comes to the foreground, the browser goes back online,
 * and a timer for the next retry (back-off in `retryDelayMs`).
 */
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { API_BASE_URL } from '@/lib/auth-api';
import { loadQueue, saveQueue, uploadLocal } from '@/lib/asset-store';
import { type AssetStatus, assetPath, retryDelayMs, type UploadEntry } from '@/lib/note-assets';

export type SyncAuth = { token: string; userId: string };

let entries: UploadEntry[] = [];
let loading: Promise<void> | null = null;
let getAuth: () => SyncAuth | null = () => null;
let running = false;
let again = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function load(): Promise<void> {
  loading ??= loadQueue().then((stored) => {
    // Anything queued while the file was being read is kept.
    const queuedMeanwhile = entries.filter((e) => !stored.some((s) => s.assetId === e.assetId));
    entries = [...stored, ...queuedMeanwhile];
    emit();
  });
  return loading;
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function persist(): Promise<void> {
  const snapshot = entries;
  writing = writing.then(() => saveQueue(snapshot)).catch(() => undefined);
  return writing;
}

function update(next: UploadEntry[]): Promise<void> {
  entries = next;
  emit();
  return persist();
}

export function statusOf(assetId: string): AssetStatus {
  const entry = entries.find((e) => e.assetId === assetId);
  return entry ? (entry.failed ? 'failed' : 'pending') : 'synced';
}

/** Photos still waiting for the server (failed ones excluded). */
export function pendingUploads(): number {
  return entries.filter((e) => !e.failed).length;
}

/** `useAssetStatus(id)`: re-renders when the photo goes from waiting to uploaded (or failed). */
export function useAssetStatus(assetId: string): AssetStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => statusOf(assetId),
    () => 'synced'
  );
}

/** Queues a photo that is already stored on the device, then tries to upload right away. */
export async function enqueueUpload(
  entry: Pick<UploadEntry, 'assetId' | 'noteId' | 'userId' | 'mime' | 'width' | 'height'>
): Promise<void> {
  await load();
  await update([
    ...entries.filter((e) => e.assetId !== entry.assetId),
    { ...entry, attempts: 0, nextAttemptAt: 0 },
  ]);
  void flushUploads();
}

/** Puts a photo the server refused (or that gave up) back in the queue. */
export async function retryUpload(assetId: string): Promise<void> {
  await load();
  await update(
    entries.map((e) =>
      e.assetId === assetId ? { ...e, failed: undefined, attempts: 0, nextAttemptAt: 0 } : e
    )
  );
  void flushUploads();
}

type Outcome = 'done' | 'drop' | 'retry' | 'failed' | 'unauthorized';

async function attempt(entry: UploadEntry, auth: SyncAuth): Promise<{ outcome: Outcome; error?: string }> {
  const query = `?width=${entry.width}&height=${entry.height}`;
  let result;
  try {
    result = await uploadLocal(entry.assetId, `${API_BASE_URL}${assetPath(entry.noteId, entry.assetId)}${query}`, {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': entry.mime,
    });
  } catch {
    return { outcome: 'retry' }; // offline or the request dropped
  }
  if (result === null) {
    return { outcome: 'drop' }; // the local copy is gone; nothing left to send
  }
  const { status, error } = result;
  if (status === 200 || status === 201) {
    return { outcome: 'done' };
  }
  if (status === 401) {
    return { outcome: 'unauthorized' };
  }
  // Only the API's own "Note not found" means the note was deleted. A bare "Not found" is a
  // server that does not have the image routes yet (web deployed before the backend): wait.
  if (status === 404 && error === 'Note not found') {
    return { outcome: 'drop' };
  }
  if (status === 400 || status === 409 || status === 413) {
    return { outcome: 'failed', error: error ?? `Upload refused (${status})` };
  }
  return { outcome: 'retry' };
}

export async function flushUploads(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    await load();
    do {
      again = false;
      for (;;) {
        const auth = getAuth();
        if (!auth) {
          break;
        }
        const now = Date.now();
        const next = entries.find((e) => e.userId === auth.userId && !e.failed && e.nextAttemptAt <= now);
        if (!next) {
          break;
        }
        const { outcome, error } = await attempt(next, auth);
        if (outcome === 'unauthorized') {
          break;
        }
        await update(
          entries.flatMap((e) => {
            if (e.assetId !== next.assetId) {
              return [e];
            }
            if (outcome === 'done' || outcome === 'drop') {
              return [];
            }
            if (outcome === 'failed') {
              return [{ ...e, failed: error ?? 'Upload refused' }];
            }
            const attempts = e.attempts + 1;
            return [{ ...e, attempts, nextAttemptAt: Date.now() + retryDelayMs(attempts) }];
          })
        );
      }
    } while (again);
  } finally {
    running = false;
  }
  scheduleRetry();
}

function scheduleRetry(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const auth = getAuth();
  const due = entries
    .filter((e) => auth && e.userId === auth.userId && !e.failed)
    .map((e) => e.nextAttemptAt);
  if (due.length > 0) {
    timer = setTimeout(() => void flushUploads(), Math.max(1000, Math.min(...due) - Date.now()));
  }
}

/**
 * Starts uploading for the signed-in account and keeps it going; call the returned function to
 * stop. `auth` is read on every attempt, so a refreshed token is picked up.
 */
export function startUploadSync(auth: () => SyncAuth | null): () => void {
  getAuth = auth;
  void load().then(() => flushUploads());

  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void flushUploads();
    }
  });
  const onOnline = () => void flushUploads();
  if (Platform.OS === 'web') {
    window.addEventListener('online', onOnline);
  }

  return () => {
    appState.remove();
    if (Platform.OS === 'web') {
      window.removeEventListener('online', onOnline);
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    getAuth = () => null;
  };
}
