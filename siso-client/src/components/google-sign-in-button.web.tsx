import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import {
  loadGoogleIdentityServices,
  setActiveGisCredentialListener,
} from '@/lib/google-auth.web';

export type GoogleSignInButtonProps = {
  onIdToken: (idToken: string) => Promise<void> | void;
  onError?: (message: string) => void;
  label?: string;
  webText?: 'signin_with' | 'signup_with' | 'continue_with';
  explicit?: boolean;
  disabled?: boolean;
  loading?: boolean;
};

const MAX_GIS_BUTTON_WIDTH = 400;
const MIN_GIS_BUTTON_WIDTH = 220;

export function GoogleSignInButton({
  onIdToken,
  onError,
  webText = 'continue_with',
  disabled = false,
  loading = false,
}: GoogleSignInButtonProps) {
  const theme = useTheme();
  const colorScheme = useColorScheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onIdTokenRef = useRef(onIdToken);
  const onErrorRef = useRef(onError);
  const busyRef = useRef(false);

  const [inFlight, setInFlight] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [measuredWidth, setMeasuredWidth] = useState<number>(320);

  const isBusy = loading || inFlight;
  const isDisabled = disabled || isBusy;

  useEffect(() => {
    onIdTokenRef.current = onIdToken;
    onErrorRef.current = onError;
    busyRef.current = isDisabled;
  }, [onIdToken, onError, isDisabled]);

  useEffect(() => {
    return setActiveGisCredentialListener((idToken) => {
      if (busyRef.current) return;
      setInFlight(true);
      Promise.resolve(onIdTokenRef.current(idToken))
        .catch((error) => {
          onErrorRef.current?.(
            error instanceof Error
              ? error.message
              : 'Something went wrong with Google sign-in. Please try again.'
          );
        })
        .finally(() => {
          setInFlight(false);
        });
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    loadGoogleIdentityServices()
      .then((api) => {
        if (cancelled) return;
        const container = containerRef.current;
        if (!container) return;

        container.innerHTML = '';
        const clampedWidth = Math.max(
          MIN_GIS_BUTTON_WIDTH,
          Math.min(MAX_GIS_BUTTON_WIDTH, Math.floor(measuredWidth))
        );

        api.renderButton(container, {
          type: 'standard',
          theme: colorScheme === 'dark' ? 'filled_black' : 'outline',
          size: 'large',
          text: webText,
          shape: 'rectangular',
          logo_alignment: 'left',
          width: clampedWidth,
        });
        setLoadFailed(false);
        setSdkReady(true);
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadFailed(true);
        onErrorRef.current?.(
          error instanceof Error ? error.message : 'Unable to load Google Sign-In.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [colorScheme, measuredWidth, webText]);

  return (
    <View
      style={styles.wrapper}
      onLayout={(event) => {
        const nextWidth = Math.floor(event.nativeEvent.layout.width);
        if (nextWidth > 0 && Math.abs(nextWidth - measuredWidth) >= 8) {
          setMeasuredWidth(nextWidth);
        }
      }}>
      <View
        pointerEvents={isDisabled ? 'none' : 'auto'}
        style={[styles.buttonSlot, isDisabled && styles.disabled]}>
        <div
          ref={containerRef}
          style={{
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            minHeight: 44,
            width: '100%',
          }}
        />
      </View>

      {isBusy ? (
        <View style={[styles.overlay, { backgroundColor: theme.background }]}>
          <ActivityIndicator color={theme.text} />
        </View>
      ) : null}

      {!sdkReady && !loadFailed && !isBusy ? (
        <View style={styles.placeholder}>
          <ActivityIndicator size="small" color={theme.textSecondary} />
        </View>
      ) : null}

      {loadFailed ? (
        <ThemedText type="small" themeColor="textSecondary" style={styles.fallbackText}>
          Google Sign-In unavailable offline.
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  buttonSlot: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: {
    opacity: 0.55,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.85,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholder: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackText: {
    textAlign: 'center',
  },
});
