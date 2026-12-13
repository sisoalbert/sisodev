import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useReducer } from 'react';
import { Platform } from 'react-native';

type UseStateHook<T> = [[boolean, T | null], (value: T | null) => void];

function useAsyncState<T>(
  initialValue: [boolean, T | null] = [true, null]
): UseStateHook<T> {
  return useReducer(
    (_state: [boolean, T | null], action: T | null = null): [boolean, T | null] => [
      false,
      action,
    ],
    initialValue
  ) as UseStateHook<T>;
}

export async function setStorageItemAsync(key: string, value: string | null) {
  if (Platform.OS === 'web') {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
    } catch (error) {
      console.error('Local storage is unavailable:', error);
    }
  } else if (value === null) {
    await SecureStore.deleteItemAsync(key);
  } else {
    await SecureStore.setItemAsync(key, value);
  }
}

export async function getStorageItemAsync(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    }
    return await SecureStore.getItemAsync(key);
  } catch (error) {
    console.error('Storage read failed:', error);
    return null;
  }
}

export function useStorageState(key: string): UseStateHook<string> {
  const [state, setState] = useAsyncState<string>();

  useEffect(() => {
    let active = true;

    if (Platform.OS === 'web') {
      try {
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        if (active) {
          setState(stored);
        }
      } catch (error) {
        console.error('Local storage is unavailable:', error);
        if (active) {
          setState(null);
        }
      }
    } else {
      SecureStore.getItemAsync(key)
        .then((value) => {
          if (active) {
            setState(value);
          }
        })
        .catch((error) => {
          console.error('SecureStore read failed:', error);
          if (active) {
            setState(null);
          }
        });
    }

    return () => {
      active = false;
    };
  }, [key, setState]);

  const setValue = useCallback(
    (value: string | null) => {
      setState(value);
      void setStorageItemAsync(key, value);
    },
    [key, setState]
  );

  return [state, setValue];
}
