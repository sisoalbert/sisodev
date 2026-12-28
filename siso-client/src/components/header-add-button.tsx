import { ActivityIndicator, StyleSheet } from 'react-native';

import { Icon } from '@/components/icon';
import { Pressable } from '@/components/pressable';
import { useTheme } from '@/hooks/use-theme';

type HeaderAddButtonProps = {
  accessibilityLabel: string;
  onPress: () => void;
  /** Shows a spinner and blocks presses while the new item is being created. */
  busy?: boolean;
};

/** The round + button in the header of the Messages, Notes and Automations tabs. */
export function HeaderAddButton({ accessibilityLabel, onPress, busy = false }: HeaderAddButtonProps) {
  const theme = useTheme();

  return (
    <Pressable
      haptic="press"
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        (pressed || busy) && styles.pressed,
      ]}>
      {busy ? (
        <ActivityIndicator color={theme.text} />
      ) : (
        <Icon name="plus" size={20} color={theme.text} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
});
