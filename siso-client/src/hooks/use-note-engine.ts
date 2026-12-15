import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { useSpen } from '@/hooks/use-spen';

/**
 * Which drawing surface a note page mounts:
 * - `spen`: Samsung S Pen on Android. The native `SpenCanvas` takes stylus input only, so a finger
 *   on the page scrolls between pages, and detaching the pen switches to the Pen tool.
 * - `touch`: iOS and other Android devices. Finger (or Apple Pencil) draws in Pen mode.
 * - `web`: an HTML `<canvas>` with pointer events (mouse, trackpad, touch, pen pressure).
 */
export type NoteEngine = 'spen' | 'touch' | 'web';

export type UseNoteEngineOptions = {
  enabled?: boolean;
  onPenDetached?: () => void;
  onPenButton?: () => void;
};

export function useNoteEngine(options: UseNoteEngineOptions = {}) {
  const spen = useSpen({
    enabled: options.enabled ?? true,
    onPenDetached: options.onPenDetached,
    onButtonPress: options.onPenButton,
  });

  let engine: NoteEngine = Platform.OS === 'web' ? 'web' : 'touch';
  if (
    Platform.OS === 'android' &&
    spen.isCanvasAvailable &&
    (spen.isSupported || Device.manufacturer?.toLowerCase() === 'samsung')
  ) {
    engine = 'spen';
  }

  return { engine, spen };
}
