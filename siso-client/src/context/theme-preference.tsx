import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  Appearance,
  Platform,
  useColorScheme as useRNColorScheme,
} from 'react-native';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedColorScheme = 'light' | 'dark';

type ThemePreferenceContextValue = {
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  colorScheme: ResolvedColorScheme;
};

const STORAGE_KEY = 'siso:theme-preference';

const emptySubscribe = () => () => {};

function useIsClient() {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
}

function readStoredPreference(): ThemePreference {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return 'system';
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === 'system' || stored === 'light' || stored === 'dark') {
      return stored;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'system';
}

const ThemePreferenceContext = createContext<ThemePreferenceContextValue | null>(null);

export function ThemePreferenceProvider({ children }: { children: ReactNode }) {
  const isClient = useIsClient();
  const systemScheme = useRNColorScheme();
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);

    if (Platform.OS === 'web') {
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage write errors.
      }
    } else {
      Appearance.setColorScheme(next === 'system' ? 'auto' : next);
    }
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.style.colorScheme =
        preference === 'system' ? 'light dark' : preference;
    }
  }, [preference]);

  const activePreference = Platform.OS === 'web' && !isClient ? 'system' : preference;
  const colorScheme: ResolvedColorScheme =
    activePreference === 'system'
      ? Platform.OS === 'web' && !isClient
        ? 'light'
        : systemScheme === 'dark'
          ? 'dark'
          : 'light'
      : activePreference;

  return (
    <ThemePreferenceContext.Provider value={{ preference, setPreference, colorScheme }}>
      {children}
    </ThemePreferenceContext.Provider>
  );
}

export function useThemePreference(): ThemePreferenceContextValue {
  const context = useContext(ThemePreferenceContext);
  const fallbackScheme = useRNColorScheme();

  if (!context) {
    return {
      preference: 'system',
      setPreference: () => {},
      colorScheme: fallbackScheme === 'dark' ? 'dark' : 'light',
    };
  }

  return context;
}
