import { StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { MAX_AGENTS_PER_USER } from '@/lib/agents-api';

const ACCENT = '#7C5CF0';

/** The pill under the office that opens the create-agent screen, or says that every desk is taken. */
export function CreateAgentButton({
  agentCount,
  onPress,
}: {
  agentCount: number;
  onPress: () => void;
}) {
  const theme = useTheme();

  if (agentCount >= MAX_AGENTS_PER_USER) {
    return (
      <View
        accessible
        style={[
          styles.button,
          styles.full,
          { borderColor: theme.backgroundSelected, backgroundColor: theme.backgroundElement },
        ]}>
        <View style={styles.text}>
          <ThemedText style={styles.title}>
            {`${agentCount} of ${MAX_AGENTS_PER_USER} desks used`}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            To free a desk, delete an agent in New chat → Manage.
          </ThemedText>
        </View>
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Create new agent"
      haptic="press"
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <View style={styles.plus}>
        <Icon name="plus" size={24} color="#FFFFFF" />
      </View>
      <View style={styles.text}>
        <ThemedText style={styles.title}>Create new agent</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Add a desk to your space
        </ThemedText>
      </View>
      <Icon name="chevron-right" size={20} color={theme.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: 14,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.four,
    borderRadius: 40,
    borderWidth: 1.5,
    borderColor: ACCENT,
    backgroundColor: `${ACCENT}1F`,
  },
  full: {
    paddingLeft: Spacing.four,
  },
  plus: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: ACCENT,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
});
