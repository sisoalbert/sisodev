/** Resolving a photo to something the image component can show: the device copy, else a download. */
import { useEffect, useState } from 'react';

import { localUri, saveDownloaded } from '@/lib/asset-store';
import { API_BASE_URL } from '@/lib/auth-api';
import { assetPath } from '@/lib/note-assets';

const inFlight = new Map<string, Promise<string | null>>();

/** The photo's local URI, downloading it first when this device does not have it yet. */
export function loadAssetUri(noteId: string, assetId: string, token: string | null): Promise<string | null> {
  const existing = inFlight.get(assetId);
  if (existing) {
    return existing;
  }
  const task = (async () => {
    const stored = await localUri(assetId);
    if (stored || !token) {
      return stored;
    }
    try {
      const response = await fetch(`${API_BASE_URL}${assetPath(noteId, assetId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        return null;
      }
      await saveDownloaded(assetId, new Uint8Array(await response.arrayBuffer()));
      return await localUri(assetId);
    } catch {
      return null; // offline: the block shows a "Tap to retry" state
    }
  })().finally(() => inFlight.delete(assetId));
  inFlight.set(assetId, task);
  return task;
}

export type AssetImageState = {
  uri: string | null;
  /** `loading` until the first answer; `missing` when neither the device nor the server has it. */
  state: 'loading' | 'ready' | 'missing';
  retry: () => void;
};

export function useAssetImage(noteId: string, assetId: string, token: string | null): AssetImageState {
  const [attempt, setAttempt] = useState(0);
  const key = `${assetId}:${attempt}`;
  const [result, setResult] = useState<{ key: string; uri: string | null } | null>(null);

  useEffect(() => {
    let alive = true;
    void loadAssetUri(noteId, assetId, token).then((uri) => {
      if (alive) {
        setResult({ key, uri });
      }
    });
    return () => {
      alive = false;
    };
  }, [noteId, assetId, token, key]);

  const settled = result?.key === key;
  return {
    uri: settled ? result.uri : null,
    state: !settled ? 'loading' : result.uri ? 'ready' : 'missing',
    retry: () => setAttempt((n) => n + 1),
  };
}
