import { router } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useSession } from '@/context/session';
import { cancelAllAlarms, canRingAlarms, syncAlarms, takeOpenedAlarm } from '@/lib/alarms';
import { reportSetAlarms } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

function logAlarmError(error: unknown) {
  if (__DEV__) {
    console.warn('[alarms]', error instanceof Error ? error.message : error);
  }
}

/**
 * App-wide alarm wiring (mounted once in the root layout): keeps the alarms in the phone's system
 * the same as the account's reminders, tells the server which ones are set (it pushes the others),
 * and opens the reminder of an alarm the user came from. Does nothing in a browser.
 */
export function useAlarmSync() {
  const { session, isLoading } = useSession();

  useEffect(() => {
    if (!canRingAlarms || isLoading) return;
    if (!session) {
      cancelAllAlarms().catch(logAlarmError);
      return;
    }

    let active = true;
    /** What was last reported, so an unchanged list is not sent again. */
    let reported: string | null = null;

    const sync = async () => {
      const { reminders, isComplete } = useRemindersStore.getState();
      const alarms = await syncAlarms(reminders, { isComplete });
      // A report replaces the previous one, so it needs the whole list.
      if (!active || !isComplete) return;
      const setIds = new Set(alarms.map((alarm) => alarm.id));
      const isKnown = reminders.every(
        (reminder) =>
          reminder.notify !== 'alarm' ||
          reminder.status !== 'scheduled' ||
          reminder.alarmSet === setIds.has(reminder.id)
      );
      const report = JSON.stringify(alarms);
      if (isKnown || report === reported) return;
      await reportSetAlarms(session, alarms);
      reported = report;
    };

    const refresh = async () => {
      // Before loading: a sync can cancel the alarm, and what it recorded goes with it.
      const openedId = await takeOpenedAlarm();
      if (!active) return;
      if (openedId) router.push({ pathname: '/automations/[id]', params: { id: openedId } });
      await useRemindersStore.getState().load(session);
    };

    const offStore = useRemindersStore.subscribe((state, previous) => {
      if (state.reminders !== previous.reminders || state.isComplete !== previous.isComplete) {
        sync().catch(logAlarmError);
      }
    });
    // Reminders also change on the web, on another phone and in agent chats.
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    void refresh();

    return () => {
      active = false;
      offStore();
      appState.remove();
    };
  }, [session, isLoading]);
}
