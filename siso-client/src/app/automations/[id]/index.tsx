import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AgentAvatar } from '@/components/agent-avatar';
import { ReadOnlyText } from '@/components/notes/read-only-text';
import { RandomCreature } from '@/components/random-creature';
import { ReminderMissing } from '@/components/reminder-missing';
import { DANGER, Group, Row, SubPage, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { useSession } from '@/context/session';
import { useReminder } from '@/hooks/use-reminder';
import { useTheme } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';
import { withoutImages } from '@/lib/markdown-text';
import {
  describeReminder,
  formatReminderTime,
  REMINDER_STATE_LABEL,
  reminderState,
  type ReminderState,
} from '@/lib/reminder-format';
import type { ReminderRepeat } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

const REPEAT_LABEL: Record<ReminderRepeat, string> = {
  none: 'Does not repeat',
  daily: 'Every day',
  weekly: 'Every week',
};

const STATE_TINT: Record<ReminderState, string> = {
  waiting: TINTS.amber,
  upcoming: TINTS.blue,
  done: TINTS.green,
  missed: TINTS.red,
  failed: TINTS.red,
};

/** One reminder (`/automations/<id>`): when and how it is sent, with edit and delete. */
export default function ReminderDetailsScreen() {
  const theme = useTheme();
  const navigation = useNavigation();
  const { session, user } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const current = useReminder(id);
  const remove = useRemindersStore((state) => state.remove);
  const setDone = useRemindersStore((state) => state.setDone);

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  /** Kept while deleting, so the page does not turn into "no longer exists" as it slides away. */
  const [deleting, setDeleting] = useState<typeof current>(undefined);
  const [isSavingDone, setIsSavingDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reminder = current ?? deleting;
  if (!reminder) return <ReminderMissing />;

  const isDeleting = deleting !== undefined;
  const chatId = reminder.delivery === 'chat' ? reminder.conversationId : null;
  const agent = reminder.agent ?? null;
  const state = reminderState(reminder);
  const isDone = reminder.outcome === 'done';
  // A repeating reminder can only be answered once it has been sent, and an older server cannot
  // save an answer at all.
  const canAnswer =
    reminder.outcome !== undefined &&
    (state !== 'upcoming' || reminder.outcome !== null || reminder.repeat === 'none');
  // The latest time is not in the counts yet.
  const doneTimes = (reminder.doneCount ?? 0) + (isDone ? 1 : 0);
  const missedTimes = (reminder.missedCount ?? 0) + (reminder.outcome === 'missed' ? 1 : 0);

  const handleToggleDone = async () => {
    if (!session || isSavingDone) return;
    setIsSavingDone(true);
    setError(null);
    try {
      await setDone(session, reminder.id, !isDone);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the reminder');
    } finally {
      setIsSavingDone(false);
    }
  };

  const handleDelete = async () => {
    if (!session || isDeleting) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    setDeleting(reminder);
    setError(null);
    try {
      await remove(session, reminder.id);
      haptic('success');
    } catch (e) {
      haptic('error');
      setError(e instanceof Error ? e.message : 'Could not delete the reminder');
      setDeleting(undefined);
      setConfirmingDelete(false);
      return;
    }
    // Another screen (e.g. a tapped notification) may have opened on top meanwhile. `dismissTo`
    // also lands on the right page when this one was opened from a link or refreshed.
    if (navigation.isFocused()) router.dismissTo('/automations');
  };

  return (
    <SubPage
      title={reminder.title}
      subtitle={
        reminder.notes ? (
          <ReadOnlyText
            markdown={withoutImages(reminder.notes)}
            fontSize={16}
            lineHeight={23}
            color={theme.textSecondary}
            linkColor={TINTS.blue}
          />
        ) : undefined
      }
      backHref="/automations">
      <Group>
        <Row
          icon={{ ios: 'clock', android: 'schedule', web: 'schedule' }}
          tint={STATE_TINT[state]}
          title={REMINDER_STATE_LABEL[state]}
          subtitle={describeReminder(reminder)}
        />
        <Row
          icon={{ ios: 'repeat', android: 'repeat', web: 'repeat' }}
          tint={TINTS.violet}
          title="Repeat"
          subtitle={REPEAT_LABEL[reminder.repeat]}
        />
        {reminder.repeat !== 'none' && doneTimes + missedTimes > 0 ? (
          <Row
            icon={{ ios: 'chart.bar', android: 'bar_chart', web: 'bar_chart' }}
            tint={TINTS.green}
            title="So far"
            subtitle={`Done ${doneTimes} · Not done ${missedTimes}`}
          />
        ) : null}
        {chatId ? (
          <Row
            icon={{ ios: 'bubble.left', android: 'chat', web: 'chat' }}
            tint={TINTS.green}
            title={`Posted by ${agent?.name ?? 'your agent'}`}
            subtitle="Open the chat"
            trailing={
              agent ? <AgentAvatar color={agent.color} eyes={agent.eyes} size={36} /> : undefined
            }
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: chatId } })}
          />
        ) : (
          <Row
            icon={{ ios: 'envelope', android: 'mail', web: 'mail' }}
            tint={TINTS.green}
            title="Emailed to you"
            subtitle={user?.email}
          />
        )}
        <Row
          icon={{ ios: 'calendar', android: 'calendar_today', web: 'calendar_today' }}
          title="Created"
          subtitle={formatReminderTime(new Date(reminder.createdAt))}
        />
      </Group>

      {error ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {error}
        </ThemedText>
      ) : null}

      <Group>
        {canAnswer ? (
          <Row
            icon={
              isDone
                ? { ios: 'arrow.uturn.backward', android: 'undo', web: 'undo' }
                : { ios: 'checkmark', android: 'check', web: 'check' }
            }
            tint={TINTS.green}
            title={isDone ? 'Mark as not done' : 'Mark as done'}
            subtitle={
              isDone
                ? chatId
                  ? `${agent?.name ?? 'Your agent'} will ask you again`
                  : undefined
                : reminder.repeat !== 'none'
                  ? 'Just the latest time; it still repeats'
                  : undefined
            }
            disabled={isDeleting || isSavingDone}
            trailing={isSavingDone ? <ActivityIndicator size="small" color={TINTS.green} /> : null}
            onPress={() => void handleToggleDone()}
          />
        ) : null}
        <Row
          icon={{ ios: 'pencil', android: 'edit', web: 'edit' }}
          tint={TINTS.amber}
          title="Edit"
          subtitle="Name, notes, time and repeat"
          disabled={isDeleting}
          onPress={() => {
            setConfirmingDelete(false);
            router.push({ pathname: '/automations/[id]/edit', params: { id: reminder.id } });
          }}
        />
        <Row
          icon={{ ios: 'trash', android: 'delete', web: 'delete' }}
          title={confirmingDelete ? 'Tap again to delete' : 'Delete'}
          subtitle={confirmingDelete ? 'This cannot be undone' : undefined}
          destructive
          disabled={isDeleting}
          trailing={isDeleting ? <ActivityIndicator size="small" color={DANGER} /> : null}
          onPress={handleDelete}
        />
      </Group>

      <View style={styles.creature}>
        <RandomCreature size={160} />
      </View>
    </SubPage>
  );
}

const styles = StyleSheet.create({
  creature: {
    alignItems: 'center',
  },
  errorText: {
    color: DANGER,
  },
});
