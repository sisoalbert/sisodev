import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAvatar } from '@/components/agent-avatar';
import { HeaderAddButton } from '@/components/header-add-button';
import { Icon } from '@/components/icon';
import { Pressable } from '@/components/pressable';
import { DANGER, Pill, SectionLabel, TINTS } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useSession } from '@/context/session';
import { useContentWidth } from '@/hooks/use-content-width';
import { useTheme } from '@/hooks/use-theme';
import { haptic } from '@/lib/haptics';
import {
  describeReminder,
  REMINDER_STATE_LABEL,
  reminderState,
  type ReminderState,
} from '@/lib/reminder-format';
import type { Reminder } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

/** Sections from top to bottom: what needs an answer comes first. */
const SECTIONS: ReminderState[] = ['waiting', 'upcoming', 'missed', 'failed', 'done'];

export default function AutomationsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const contentWidth = useContentWidth();
  const { session, user } = useSession();
  const { reminders, status, error, load, setDone } = useRemindersStore();

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [doneError, setDoneError] = useState<string | null>(null);

  const canUse = user?.emailVerified ?? false;

  // On every visit: reminders also change in the chats (a 👍, or telling the agent) and over time.
  useFocusEffect(
    useCallback(() => {
      if (session) {
        void load(session);
      }
    }, [session, load])
  );

  const handleMarkDone = async (reminder: Reminder) => {
    if (!session || savingId) return;
    setSavingId(reminder.id);
    setDoneError(null);
    try {
      await setDone(session, reminder.id, true);
    } catch (e) {
      setDoneError(e instanceof Error ? e.message : 'Could not mark the reminder as done');
    } finally {
      setSavingId(null);
    }
  };

  const handleRefresh = useCallback(async () => {
    if (!session) return;
    haptic('tap');
    setIsRefreshing(true);
    await load(session);
    setIsRefreshing(false);
  }, [session, load]);

  const renderReminder = (reminder: Reminder) => {
    const chatId = reminder.delivery === 'chat' ? reminder.conversationId : null;
    const agent = reminder.agent ?? null;
    const isAlarm = !chatId && reminder.notify === 'alarm';
    const state = reminderState(reminder);
    const canMarkDone = state === 'waiting' || state === 'missed';
    // How the last time of a repeating reminder went, once it is answered.
    const lastTime = state === 'upcoming' ? reminder.outcome : null;
    return (
      <View
        key={reminder.id}
        style={[
          styles.reminder,
          { backgroundColor: theme.backgroundElement, borderColor: theme.backgroundSelected },
        ]}>
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Opens the reminder's details"
          onPress={() => router.push({ pathname: '/automations/[id]', params: { id: reminder.id } })}
          style={({ pressed }) => [styles.reminderMain, pressed && styles.pressed]}>
          {agent ? <AgentAvatar color={agent.color} eyes={agent.eyes} size={36} /> : null}
          <View style={styles.reminderText}>
            <ThemedText style={styles.reminderTitle} numberOfLines={2}>
              {reminder.title}
            </ThemedText>
            <ThemedText
              type="small"
              themeColor="textSecondary"
              style={state === 'failed' ? styles.errorText : undefined}>
              {describeReminder(reminder)}
            </ThemedText>
            {reminder.repeat !== 'none' || chatId || isAlarm || lastTime ? (
              <View style={styles.pillRow}>
                {reminder.repeat !== 'none' ? (
                  <Pill
                    label={reminder.repeat === 'daily' ? 'Daily' : 'Weekly'}
                    color={TINTS.violet}
                  />
                ) : null}
                {isAlarm ? <Pill label="Alarm" color={TINTS.amber} /> : null}
                {chatId ? <Pill label={`In chat · ${agent?.name ?? 'Agent'}`} color={TINTS.blue} /> : null}
                {lastTime ? (
                  <Pill
                    label={lastTime === 'done' ? 'Last time: done' : 'Last time: not done'}
                    color={lastTime === 'done' ? TINTS.green : TINTS.amber}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
          {canMarkDone ? null : <Icon name="chevron-right" size={18} color={theme.textSecondary} />}
        </Pressable>
        {canMarkDone ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Mark ${reminder.title} as done`}
            disabled={savingId !== null}
            onPress={() => void handleMarkDone(reminder)}
            style={({ pressed }) => [
              styles.doneButton,
              { backgroundColor: `${TINTS.green}26` },
              pressed && styles.pressed,
            ]}>
            {savingId === reminder.id ? (
              <ActivityIndicator size="small" color={TINTS.green} />
            ) : (
              <ThemedText type="smallBold" style={{ color: TINTS.green }}>
                Mark done
              </ThemedText>
            )}
          </Pressable>
        ) : null}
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
          <ThemedText themeColor="textSecondary" numberOfLines={1}>
            Reminders, alarms and emails.
          </ThemedText>
        </View>
        <HeaderAddButton
          accessibilityLabel="New reminder"
          onPress={() => router.push('/automations/create')}
        />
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
            Your account email is {user.email}. Tap to verify it.
          </ThemedText>
        </Pressable>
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
            Tap + to add one: a push notification, an alarm or an email.
          </ThemedText>
        </View>
      ) : null}

      {doneError ? (
        <ThemedText accessibilityRole="alert" type="small" style={styles.errorText}>
          {doneError}
        </ThemedText>
      ) : null}

      {SECTIONS.map((state) => {
        const items = reminders.filter((reminder) => reminderState(reminder) === state);
        return items.length > 0 ? (
          <View key={state} style={styles.section}>
            <SectionLabel>{REMINDER_STATE_LABEL[state]}</SectionLabel>
            {items.map(renderReminder)}
          </View>
        ) : null;
      })}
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
  doneButton: {
    minWidth: 64,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 20,
    paddingHorizontal: Spacing.three,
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
});
