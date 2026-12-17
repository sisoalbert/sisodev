import type { ReactNode } from 'react';

/** Only Android needs the keyboard controller's provider (`keyboard-provider.android.tsx`). */
export function KeyboardProvider({ children }: { children: ReactNode }) {
  return children;
}
