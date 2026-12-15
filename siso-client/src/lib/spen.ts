import type {
  SpenConnectionState,
  SpenEventPayload,
  SpenInsertionState,
} from '@/lib/spen-types';

export type {
  SpenCanvasPoint,
  SpenCanvasViewProps,
  SpenConnectionState,
  SpenEventPayload,
  SpenInsertionState,
} from '@/lib/spen-types';

export function isSpenModuleAvailable(): boolean {
  return false;
}

export function isSpenCanvasAvailable(): boolean {
  return false;
}

export async function isSpenSupported(): Promise<boolean> {
  return false;
}

export async function getSpenInsertionState(): Promise<SpenInsertionState> {
  return 'unknown';
}

export function subscribeSpenInsertionState(
  _listener: (state: SpenInsertionState) => void
): () => void {
  return () => {};
}

export function subscribeSpenConnectionState(
  _listener: (state: SpenConnectionState) => void
): () => void {
  return () => {};
}

export function subscribeSpenEvents(_listener: (event: SpenEventPayload) => void): () => void {
  return () => {};
}
