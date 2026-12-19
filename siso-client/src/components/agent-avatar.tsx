import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';

import { AGENT_COLORS, type AgentAppearance, frogUri } from '@/lib/frog';

type AgentAvatarProps = {
  color: AgentAppearance['color'];
  eyes: number;
  size?: number;
};

/** Round avatar for an AI agent: the frog in the agent's color, with its own eyes. */
export function AgentAvatar({ color, eyes, size = 64 }: AgentAvatarProps) {
  const ink = AGENT_COLORS[color] ?? AGENT_COLORS.blue;
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Agent avatar"
      style={[
        styles.circle,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: Math.max(1.5, size / 36),
          borderColor: ink,
          backgroundColor: `${ink}26`,
        },
      ]}>
      <Image
        source={{ uri: frogUri(eyes, ink) }}
        accessibilityIgnoresInvertColors
        contentFit="contain"
        style={{ width: size * 0.82, height: size * 0.82 }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
