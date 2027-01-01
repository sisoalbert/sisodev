import { router, useNavigation } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { CreatureAnimation } from '@/components/creature-animation';
import { Pressable } from '@/components/pressable';
import { ReminderForm } from '@/components/reminder-form';
import { SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useTheme } from '@/hooks/use-theme';
import { formatReminderTime } from '@/lib/reminder-format';
import type { Reminder, ReminderInput } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

function goBackToList() {
  if (router.canGoBack()) {
    router.back();
  } else {
    router.replace('/automations');
  }
}

/** Shown once the reminder is saved: a happy creature, then back to the list. */
function ReminderCreated({ reminder }: { reminder: Reminder }) {
  const theme = useTheme();
  const navigation = useNavigation();
  const hasLeft = useRef(false);

  const leave = () => {
    // The screen stays mounted while it slides away, and another screen (e.g. a tapped
    // notification) can open on top of it: never go back twice or from the wrong screen.
    if (hasLeft.current || !navigation.isFocused()) return;
    hasLeft.current = true;
    goBackToList();
  };

  return (
    <View style={[styles.created, { backgroundColor: theme.background }]}>
      <CreatureAnimation mood="happy" size={240} loops={2} onFinish={leave} />
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.createdText}>
        <ThemedText type="subtitle" style={styles.centeredText}>
          {reminder.notify === 'alarm' ? 'Alarm set' : 'Reminder set'}
        </ThemedText>
        <ThemedText themeColor="textSecondary" numberOfLines={2} style={styles.centeredText}>
          {reminder.title}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary" style={styles.centeredText}>
          {formatReminderTime(new Date(reminder.remindAt))}
        </ThemedText>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={leave}
        style={({ pressed }) => [
          styles.primaryButton,
          styles.doneButton,
          { backgroundColor: theme.text },
          pressed && styles.pressed,
        ]}>
        <ThemedText type="smallBold" style={{ color: theme.background }}>
          Done
        </ThemedText>
      </Pressable>
    </View>
  );
}

export default function CreateReminderScreen() {
  const { session, user } = useSession();
  const create = useRemindersStore((state) => state.create);
  const [created, setCreated] = useState<Reminder | null>(null);

  const canUse = user?.emailVerified ?? false;

  const handleCreate = async (input: ReminderInput) => {
    if (!session) throw new Error('Sign in to add a reminder');
    setCreated(await create(session, input));
  };

  if (created) return <ReminderCreated reminder={created} />;

  return (
    <SubPage
      title="New reminder"
      subtitle="Get a push notification, an alarm or an email when it is due."
      backHref="/automations">
      {user && !canUse ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/verify-email')}
          style={({ pressed }) => [
            styles.card,
            { backgroundColor: `${TINTS.amber}1f`, borderColor: `${TINTS.amber}66` },
            pressed && styles.pressed,
          ]}>
          <ThemedText type="smallBold">Verify your email to use reminders</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Your account email is {user.email}. Tap to verify it.
          </ThemedText>
        </Pressable>
      ) : null}

      <ReminderForm submitLabel="Add reminder" disabled={!canUse} onSubmit={handleCreate} />
    </SubPage>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  primaryButton: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  created: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.four,
    padding: Spacing.four,
  },
  createdText: {
    alignItems: 'center',
    gap: Spacing.one,
  },
  centeredText: {
    textAlign: 'center',
  },
  doneButton: {
    minWidth: 160,
    paddingHorizontal: Spacing.four,
  },
  pressed: {
    opacity: 0.65,
  },
});
