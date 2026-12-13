import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { useAvatarAccentColor } from '@/store/profile-prefs-store';

export function getInitials(username: string | null | undefined, email: string | null | undefined) {
  const source = username || email?.split('@')[0] || '';
  const letters = source.replace(/[^a-zA-Z0-9]/g, '');
  return (letters.slice(0, 2) || '?').toUpperCase();
}

type AvatarBadgeProps = {
  username?: string | null;
  email?: string | null;
  size?: number;
  /** Overrides the saved accent, e.g. for the color picker preview. */
  color?: string;
};

/** Circular initials avatar with an accent-colored ring. */
export function AvatarBadge({ username, email, size = 64, color }: AvatarBadgeProps) {
  const theme = useTheme();
  const accent = useAvatarAccentColor();
  const ringColor = color ?? accent;
  const ring = Math.max(2, Math.round(size / 28));
  const gap = Math.max(2, Math.round(size / 18));

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Profile avatar"
      style={[
        styles.ring,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: ring,
          borderColor: ringColor,
          padding: gap,
        },
      ]}>
      <View
        style={[
          styles.inner,
          { borderRadius: size / 2, backgroundColor: theme.backgroundSelected },
        ]}>
        <ThemedText style={{ fontSize: size * 0.32, fontWeight: '700', lineHeight: size * 0.4 }}>
          {getInitials(username, email)}
        </ThemedText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  inner: {
    flex: 1,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
