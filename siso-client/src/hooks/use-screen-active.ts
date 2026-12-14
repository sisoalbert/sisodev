import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * True only while the screen is the focused route AND the app is in the foreground (on web:
 * the tab is visible). Used to avoid sending read receipts for messages the user cannot see.
 */
export function useScreenActive(): boolean {
  const focused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => subscription?.remove();
  }, []);

  return focused && appActive;
}
