import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { requestGoogleIdToken } from '@/lib/google-auth';

export type GoogleSignInButtonProps = {
  onIdToken: (idToken: string) => Promise<void> | void;
  onError?: (message: string) => void;
  label?: string;
  webText?: 'signin_with' | 'signup_with' | 'continue_with';
  explicit?: boolean;
  disabled?: boolean;
  loading?: boolean;
};

export function GoogleSignInButton({
  onIdToken,
  onError,
  label = 'Continue with Google',
  explicit = false,
  disabled = false,
  loading = false,
}: GoogleSignInButtonProps) {
  const theme = useTheme();
  const [inFlight, setInFlight] = useState(false);

  const isBusy = loading || inFlight;
  const isDisabled = disabled || isBusy;

  const handlePress = async () => {
    if (isDisabled) return;

    setInFlight(true);
    try {
      const result = await requestGoogleIdToken({ explicit });
      if (result.status === 'success') {
        await onIdToken(result.idToken);
      }
    } catch (error) {
      onError?.(
        error instanceof Error
          ? error.message
          : 'Something went wrong with Google sign-in. Please try again.'
      );
    } finally {
      setInFlight(false);
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, busy: isBusy }}
      disabled={isDisabled}
      onPress={handlePress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: theme.background, borderColor: theme.text },
        (pressed || isDisabled) && styles.pressed,
      ]}>
      {isBusy ? (
        <ActivityIndicator color={theme.text} />
      ) : (
        <View style={styles.content}>
          <View style={[styles.badge, { backgroundColor: theme.backgroundElement }]}>
            <ThemedText style={styles.badgeGlyph}>G</ThemedText>
          </View>
          <ThemedText style={styles.label}>{label}</ThemedText>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 54,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  badge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeGlyph: {
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 18,
  },
  label: {
    fontSize: 16,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
});
