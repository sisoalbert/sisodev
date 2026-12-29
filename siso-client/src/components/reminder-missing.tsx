import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { Pressable } from '@/components/pressable';
import { DANGER, SubPage } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { useRemindersStore } from '@/store/reminders-store';

/** What a reminder's pages show without the reminder: loading, a failed load, or already deleted. */
export function ReminderMissing() {
  const theme = useTheme();
  const { session } = useSession();
  const { status, isLoading, error, load } = useRemindersStore();

  return (
    <SubPage title="Reminder" backHref="/automations">
      <View style={styles.centered}>
        {isLoading ? (
          <ActivityIndicator color={theme.text} />
        ) : status === 'error' ? (
          <>
            <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
              {error ?? 'Could not load this reminder'}
            </ThemedText>
            <Pressable
              accessibilityRole="button"
              onPress={() => session && load(session)}
              style={({ pressed }) => [
                styles.retryButton,
                { borderColor: theme.text },
                pressed && styles.pressed,
              ]}>
              <ThemedText type="smallBold">Try again</ThemedText>
            </Pressable>
          </>
        ) : status === 'ready' ? (
          <ThemedText themeColor="textSecondary">This reminder no longer exists.</ThemedText>
        ) : (
          <ActivityIndicator color={theme.text} />
        )}
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  centered: {
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.five,
  },
  errorText: {
    color: DANGER,
  },
  retryButton: {
    borderWidth: 1.5,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  pressed: {
    opacity: 0.65,
  },
});
