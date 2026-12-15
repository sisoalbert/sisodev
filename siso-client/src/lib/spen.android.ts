import { NativeModules, TurboModuleRegistry, UIManager } from 'react-native';

import type {
  ReactNativeSpenLibrary,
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

let cachedModule: ReactNativeSpenLibrary | null | undefined;

export function isSpenModuleAvailable(): boolean {
  try {
    return Boolean(TurboModuleRegistry.get('SpenModule') ?? NativeModules.SpenModule);
  } catch {
    return false;
  }
}

export function isSpenCanvasAvailable(): boolean {
  try {
    return Boolean(UIManager.getViewManagerConfig?.('SpenCanvas'));
  } catch {
    return false;
  }
}

function loadSpenLibrary(): ReactNativeSpenLibrary | null {
  if (cachedModule !== undefined) {
    return cachedModule;
  }
  if (!isSpenModuleAvailable()) {
    cachedModule = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedModule = require('react-native-s-pen') as ReactNativeSpenLibrary;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

export async function isSpenSupported(): Promise<boolean> {
  const lib = loadSpenLibrary();
  if (!lib) {
    return false;
  }
  try {
    return await lib.SPen.isSupported();
  } catch {
    return false;
  }
}

export async function getSpenInsertionState(): Promise<SpenInsertionState> {
  const lib = loadSpenLibrary();
  if (!lib) {
    return 'unknown';
  }
  try {
    return await lib.SPen.getPenInsertionState();
  } catch {
    return 'unknown';
  }
}

export function subscribeSpenInsertionState(
  listener: (state: SpenInsertionState) => void
): () => void {
  const lib = loadSpenLibrary();
  if (!lib) {
    return () => {};
  }
  try {
    return lib.SPen.addPenInsertionStateListener(listener);
  } catch {
    return () => {};
  }
}

export function subscribeSpenConnectionState(
  listener: (state: SpenConnectionState) => void
): () => void {
  const lib = loadSpenLibrary();
  if (!lib) {
    return () => {};
  }
  try {
    return lib.SPen.addConnectionStateListener(listener);
  } catch {
    return () => {};
  }
}

export function subscribeSpenEvents(listener: (event: SpenEventPayload) => void): () => void {
  const lib = loadSpenLibrary();
  if (!lib) {
    return () => {};
  }
  try {
    return lib.SPen.addListener(listener);
  } catch {
    return () => {};
  }
}
