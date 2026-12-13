import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type FormatAction = 'bold' | 'italic' | 'heading' | 'bullet';

const BUTTONS: { action: FormatAction; label: string; hint: string }[] = [
  { action: 'bold', label: 'B', hint: 'Bold' },
  { action: 'italic', label: 'I', hint: 'Italic' },
  { action: 'heading', label: 'H', hint: 'Heading' },
  { action: 'bullet', label: '•', hint: 'Bullet list' },
];

export function NoteToolbar({ onAction }: { onAction: (action: FormatAction) => void }) {
  const theme = useTheme();

  return (
    <View style={[styles.bar, { borderColor: theme.text }]}>
      {BUTTONS.map((button) => (
        <Pressable
          key={button.action}
          accessibilityRole="button"
          accessibilityLabel={button.hint}
          // Keep the text input focused (and its selection intact) on web while tapping.
          onPressIn={(event) => event.preventDefault?.()}
          onPress={() => onAction(button.action)}
          style={({ pressed }) => [styles.button, pressed && { backgroundColor: theme.backgroundSelected }]}>
          <ThemedText
            style={[
              styles.label,
              button.action === 'bold' && styles.bold,
              button.action === 'italic' && styles.italic,
              button.action === 'heading' && styles.bold,
            ]}>
            {button.label}
          </ThemedText>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    borderWidth: 1.5,
    borderRadius: 12,
    overflow: 'hidden',
  },
  button: {
    width: 44,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
  },
  label: {
    fontSize: 17,
    lineHeight: 22,
  },
  bold: {
    fontWeight: '800',
  },
  italic: {
    fontStyle: 'italic',
  },
});
