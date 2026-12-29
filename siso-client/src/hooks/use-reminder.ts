import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';

import { useSession } from '@/context/session';
import type { Reminder } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

/**
 * One reminder from the store. The list is loaded on every visit: the page can be opened from a
 * chat, where an agent has just created or changed the reminder.
 */
export function useReminder(id: string): Reminder | undefined {
  const { session } = useSession();
  const reminder = useRemindersStore((state) => state.reminders.find((item) => item.id === id));
  const load = useRemindersStore((state) => state.load);

  useFocusEffect(
    useCallback(() => {
      if (session) {
        void load(session);
      }
    }, [session, load])
  );

  return reminder;
}
