import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const ACCENT = '#7C5CF0';

/** The pill under the office that opens the create-agent screen. */
export function CreateAgentButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Create new agent"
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
