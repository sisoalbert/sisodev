import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { ThemedText } from '@/components/themed-text';
import type { AgentAppearance } from '@/lib/frog';
import { useTheme } from '@/hooks/use-theme';

// Transparent for now (keeps the layout); a per-user ring color can be passed via `ringColor` later.
const DEFAULT_RING_COLOR = 'transparent';

export function getInitials(username: string | null | undefined, email: string | null | undefined) {
  const source = username || email?.split('@')[0] || '';
  const letters = source.replace(/[^a-zA-Z0-9]/g, '');
  return (letters.slice(0, 2) || '?').toUpperCase();
}

type AvatarBadgeProps = {
  username?: string | null;
  email?: string | null;
  /** Profile photo URL; initials are shown when it is missing. */
  imageUrl?: string | null;
  /** An AI agent draws its frog instead of a photo or initials. */
  agent?: AgentAppearance | null;
  size?: number;
  /** Outline color around the photo. Transparent by default. */
  ringColor?: string;
};

/** Circular avatar with a ring: the profile photo when there is one, otherwise initials. */
export function AvatarBadge({ username, email, imageUrl, agent, size = 64, ringColor = DEFAULT_RING_COLOR }: AvatarBadgeProps) {
  const theme = useTheme();
  const ring = Math.max(2, Math.round(size / 28));
  const gap = Math.max(2, Math.round(size / 18));

  if (agent) {
    return <AgentAvatar color={agent.color} eyes={agent.eyes} size={size} />;
  }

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
        {imageUrl ? (
          <Image
            source={{ uri: imageUrl }}
            accessibilityIgnoresInvertColors
            contentFit="cover"
            transition={150}
            style={styles.image}
          />
        ) : (
          <ThemedText style={{ fontSize: size * 0.32, fontWeight: '700', lineHeight: size * 0.4 }}>
            {getInitials(username, email)}
          </ThemedText>
        )}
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
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: '100%',
  },
});
