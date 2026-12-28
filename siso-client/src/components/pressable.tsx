import type { ComponentPropsWithRef } from 'react';
import { type GestureResponderEvent, Pressable as NativePressable } from 'react-native';

import { haptic as playHaptic, type HapticKind } from '@/lib/haptics';

type PressableProps = ComponentPropsWithRef<typeof NativePressable> & {
  /** The vibration on press; by default `select` for options and `tap` otherwise. */
  haptic?: HapticKind | false;
};

const SELECTION_ROLES = new Set<unknown>(['radio', 'tab', 'checkbox', 'switch']);

/** React Native's `Pressable` with haptic feedback. Use it instead of the original everywhere. */
export function Pressable({ haptic, onPress, onLongPress, ...props }: PressableProps) {
  const kind = haptic ?? (SELECTION_ROLES.has(props.accessibilityRole) ? 'select' : 'tap');

  return (
    <NativePressable
      {...props}
      onPress={
        onPress
          ? (event: GestureResponderEvent) => {
              if (kind) playHaptic(kind);
              onPress(event);
            }
          : onPress
      }
      onLongPress={
        onLongPress
          ? (event: GestureResponderEvent) => {
              if (kind) playHaptic('press');
              onLongPress(event);
            }
          : onLongPress
      }
    />
  );
}
