import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar } from '@/components/agent-avatar';
import { Icon } from '@/components/icon';
import { DANGER, Pill, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { formatReminderTime } from '@/lib/reminder-format';
import type { Reminder } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

function describeReminder(reminder: Reminder): string {
  const when = formatReminderTime(new Date(reminder.remindAt));
  switch (reminder.status) {
    case 'scheduled':
      return reminder.repeat === 'none' ? when : `Next: ${when}`;
    case 'sent': {
      const verb = reminder.delivery === 'chat' ? 'Posted' : 'Sent';
      return `${verb} ${formatReminderTime(new Date(reminder.lastSentAt ?? reminder.remindAt))}`;
    }
    case 'failed':
      return `Could not be sent (${when})`;
  }
}

export default function AutomationsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const { session, user } = useSession();
  const { reminders, status, error, load, remove } = useRemindersStore();

  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const canUse = user?.emailVerified ?? false;
  const upcoming = reminders.filter((reminder) => reminder.status === 'scheduled');
  const finished = reminders.filter((reminder) => reminder.status !== 'scheduled');

  useEffect(() => {
    if (session) {
      void load(session);
    }
  }, [session, load]);

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    setIsRefreshing(true);
    await load(session);
    setIsRefreshing(false);
  }, [session, load]);

  const handleDelete = useCallback(
    async (id: string) => {
      if (!session || deletingId) return;
      setDeletingId(id);
      setDeleteError(null);
      try {
        await remove(session, id);
      } catch (e) {
        setDeleteError(e instanceof Error ? e.message : 'Could not delete the reminder');
      } finally {
        setDeletingId(null);
      }
    },
    [session, deletingId, remove]
  );

  const renderReminder = (reminder: Reminder) => {
    const isDeleting = deletingId === reminder.id;
    const chatId = reminder.delivery === 'chat' ? reminder.conversationId : null;
    const agent = reminder.agent ?? null;
    return (
      <View
        key={reminder.id}
        style={[
          styles.reminder,
          { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        ]}>
        <Pressable
          accessibilityRole={chatId ? 'button' : undefined}
          accessibilityHint={chatId ? 'Opens the chat this reminder is posted in' : undefined}
          disabled={!chatId}
          onPress={() => chatId && router.push({ pathname: '/chat/[id]', params: { id: chatId } })}
          style={({ pressed }) => [styles.reminderMain, pressed && styles.pressed]}>
          {agent ? <AgentAvatar color={agent.color} eyes={agent.eyes} size={36} /> : null}
          <View style={styles.reminderText}>
            <ThemedText style={styles.reminderTitle} numberOfLines={2}>
              {reminder.title}
            </ThemedText>
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={reminder.status === 'failed' ? styles.errorText : undefined}>
              {describeReminder(reminder)}
            </ThemedText>
            {reminder.repeat !== 'none' || chatId ? (
              <View style={styles.pillRow}>
                {reminder.repeat !== 'none' ? (
                  <Pill
                    label={reminder.repeat === 'daily' ? 'Daily' : 'Weekly'}
                    color={TINTS.violet}
                  />
                ) : null}
                {chatId ? <Pill label={`In chat · ${agent?.name ?? 'Agent'}`} color={TINTS.blue} /> : null}
              </View>
            ) : null}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete reminder ${reminder.title}`}
          disabled={isDeleting}
          onPress={() => handleDelete(reminder.id)}
          hitSlop={8}
          style={({ pressed }) => [styles.deleteButton, (pressed || isDeleting) && styles.pressed]}>
          {isDeleting ? (
            <ActivityIndicator size="small" color={DANGER} />
          ) : (
            <ThemedText type="smallBold" style={styles.deleteLabel}>
              Delete
            </ThemedText>
          )}
        </Pressable>
      </View>
    );
  };

  return (
    <ScrollView
      style={[styles.scrollView, { backgroundColor: theme.background }]}
      refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />}
      contentContainerStyle={[
        styles.contentContainer,
        contentWidth !== undefined && { width: contentWidth },
        {
          paddingTop: insets.top + Spacing.three,
          paddingBottom: 108 + insets.bottom,
          paddingLeft: Math.max(Spacing.four, insets.left),
          paddingRight: Math.max(Spacing.four, insets.right),
        },
      ]}>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <ThemedText type="title" style={styles.title}>
            Automations
          </ThemedText>
          <ThemedText themeColor="textSecondary">
            Reminders you add here are emailed to you. Ones your agents set are posted in their chat.
          </ThemedText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New reminder"
          onPress={() => router.push('/automations/create')}
          style={({ pressed }) => [
            styles.addButton,
            { borderColor: theme.text },
            pressed && styles.pressed,
          ]}>
          <Icon name="plus" size={20} color={theme.text} />
        </Pressable>
      </View>

      {user && !canUse ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push('/verify-email')}
          style={({ pressed }) => [
            styles.notice,
            { backgroundColor: `${TINTS.amber}1f`, borderColor: `${TINTS.amber}66` },
            pressed && styles.pressed,
          ]}>
          <ThemedText type="smallBold">Verify your email to use reminders</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Reminders are sent to {user.email}. Tap to verify it.
          </ThemedText>
        </Pressable>
      ) : null}

      {deleteError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {deleteError}
        </ThemedText>
      ) : null}

      {status === 'loading' && reminders.length === 0 ? (
        <ActivityIndicator color={theme.text} style={styles.centered} />
      ) : null}

      {status === 'error' && reminders.length === 0 ? (
        <View style={styles.centered}>
          <ThemedText type="small" style={styles.errorText}>
            {error ?? 'Could not load your reminders'}
          </ThemedText>
          <Pressable
            accessibilityRole="button"
            onPress={() => session && load(session)}
            style={[styles.retryButton, { borderColor: theme.text }]}>
            <ThemedText type="smallBold">Try again</ThemedText>
          </Pressable>
        </View>
      ) : null}

      {status === 'ready' && reminders.length === 0 ? (
        <View style={[styles.empty, { borderColor: theme.textSecondary }]}>
          <ThemedText type="smallBold">No reminders yet</ThemedText>
          <ThemedText themeColor="textSecondary" type="small">
            Tap + to add one and it will land in your inbox on time.
          </ThemedText>
        </View>
      ) : null}

      {upcoming.length > 0 ? (
        <View style={styles.section}>
          <SectionLabel>Upcoming</SectionLabel>
          {upcoming.map(renderReminder)}
        </View>
      ) : null}

      {finished.length > 0 ? (
        <View style={styles.section}>
          <SectionLabel>Done</SectionLabel>
          {finished.map(renderReminder)}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    gap: Spacing.three,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.three,
  },
  headerText: {
    flex: 1,
    gap: Spacing.two,
  },
  title: {
    fontSize: 40,
    lineHeight: 44,
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notice: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 18,
    padding: Spacing.three,
    gap: Spacing.one,
  },
  pressed: {
    opacity: 0.65,
  },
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
  empty: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 14,
    padding: Spacing.four,
    gap: Spacing.one,
    alignItems: 'center',
  },
  section: {
    gap: Spacing.two,
  },
  reminder: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: Spacing.three,
  },
  reminderMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
  },
  reminderText: {
    flex: 1,
    gap: Spacing.one,
  },
  reminderTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
    marginTop: Spacing.one,
  },
  deleteButton: {
    minWidth: 56,
    alignItems: 'center',
  },
  deleteLabel: {
    color: DANGER,
  },
});
