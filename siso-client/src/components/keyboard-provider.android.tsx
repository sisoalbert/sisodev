import type { ReactNode } from 'react';
import { KeyboardProvider as ControllerProvider } from 'react-native-keyboard-controller';

/** Feeds the real keyboard height to `KeyboardAvoider` on Android. */
export function KeyboardProvider({ children }: { children: ReactNode }) {
  return <ControllerProvider>{children}</ControllerProvider>;
}
