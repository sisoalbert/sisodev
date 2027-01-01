import DateTimePicker from '@expo/ui/community/datetime-picker';
import { useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useThemePreference } from '@/context/theme-preference';
import { useTheme } from '@/hooks/use-theme';

export type DateTimeFieldProps = {
  value: Date;
  minimumDate: Date;
  maximumDate: Date;
  onChange: (value: Date) => void;
};

/** Picks a day and a time. iOS has one picker for both; Android has a dialog for each. */
export function DateTimeField({ value, minimumDate, maximumDate, onChange }: DateTimeFieldProps) {
  const theme = useTheme();
  const { colorScheme } = useThemePreference();
  const themeVariant = colorScheme === 'dark' ? 'dark' : 'light';
  /** Android: the dialog that is open. */
  const [dialog, setDialog] = useState<'date' | 'time' | null>(null);

  const handleChange = (selected: Date) => {
    const next = new Date(value);
    if (dialog !== 'time') {
      next.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
    }
    if (dialog !== 'date') {
      next.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
    }
    setDialog(null);
    onChange(next);
  };

  if (Platform.OS === 'ios') {
    return (
      <View style={styles.row}>
        <DateTimePicker
          mode="datetime"
          display="compact"
          value={value}
          minimumDate={minimumDate}
          maximumDate={maximumDate}
          themeVariant={themeVariant}
          onValueChange={(_event, selected) => handleChange(selected)}
        />
      </View>
    );
  }

  const renderButton = (kind: 'date' | 'time', label: string, text: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${text}`}
      onPress={() => setDialog(kind)}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <ThemedText type="smallBold">{text}</ThemedText>
    </Pressable>
  );

  return (
    <View style={styles.row}>
      {renderButton(
        'date',
        'Date',
        value.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
      )}
      {renderButton(
        'time',
        'Time',
        value.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      )}
      {dialog ? (
        <DateTimePicker
          key={dialog}
          mode={dialog}
          presentation="dialog"
          value={value}
          minimumDate={dialog === 'date' ? minimumDate : undefined}
          maximumDate={dialog === 'date' ? maximumDate : undefined}
          themeVariant={themeVariant}
          onValueChange={(_event, selected) => handleChange(selected)}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  button: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  pressed: {
    opacity: 0.65,
  },
});
