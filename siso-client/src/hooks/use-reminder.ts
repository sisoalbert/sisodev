import { useEffect } from 'react';

import { useSession } from '@/context/session';
import type { Reminder } from '@/lib/reminders-api';
import { useRemindersStore } from '@/store/reminders-store';

/** One reminder from the store, loading the list first when the page was opened from a link. */
export function useReminder(id: string): Reminder | undefined {
  const { session } = useSession();
  const reminder = useRemindersStore((state) => state.reminders.find((item) => item.id === id));
  const status = useRemindersStore((state) => state.status);
  const load = useRemindersStore((state) => state.load);

  useEffect(() => {
    if (session && status === 'idle') {
      void load(session);
    }
  }, [session, status, load]);

  return reminder;
}
