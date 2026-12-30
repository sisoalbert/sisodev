import { create } from 'zustand';

import {
  createReminder,
  deleteReminder,
  listReminders,
  type Reminder,
  type ReminderInput,
  setReminderDone,
  updateReminder,
} from '@/lib/reminders-api';

type Status = 'idle' | 'loading' | 'ready' | 'error';

type RemindersState = {
  reminders: Reminder[];
  status: Status;
  /** True during every load, also when `status` stays `ready` because older reminders are shown. */
  isLoading: boolean;
  /** `reminders` is the whole list from the server, not just what was created before it loaded. */
  isComplete: boolean;
  error: string | null;
  load: (token: string) => Promise<void>;
  create: (token: string, input: ReminderInput) => Promise<Reminder>;
  update: (token: string, id: string, input: ReminderInput) => Promise<void>;
  setDone: (token: string, id: string, done: boolean) => Promise<void>;
  remove: (token: string, id: string) => Promise<void>;
  reset: () => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

/** Same order as the API: upcoming (soonest first), then finished (latest first). */
function sortReminders(reminders: Reminder[]): Reminder[] {
  return [...reminders].sort((a, b) => {
    const aUpcoming = a.status === 'scheduled';
    const bUpcoming = b.status === 'scheduled';
    if (aUpcoming !== bUpcoming) {
      return aUpcoming ? -1 : 1;
    }
    return aUpcoming ? a.remindAt.localeCompare(b.remindAt) : b.remindAt.localeCompare(a.remindAt);
  });
}

export const useRemindersStore = create<RemindersState>((set) => ({
  reminders: [],
  status: 'idle',
  isLoading: false,
  isComplete: false,
  error: null,

  load: async (token) => {
    set((state) => ({ status: state.reminders.length > 0 ? state.status : 'loading', isLoading: true, error: null }));
    try {
      const reminders = await listReminders(token);
      set({ reminders, status: 'ready', isLoading: false, isComplete: true, error: null });
    } catch (error) {
      set({ status: 'error', isLoading: false, error: errorMessage(error) });
    }
  },

  create: async (token, input) => {
    const reminder = await createReminder(token, input);
    set((state) => ({ reminders: sortReminders([reminder, ...state.reminders]), status: 'ready' }));
    return reminder;
  },

  update: async (token, id, input) => {
    const updated = await updateReminder(token, id, input);
    set((state) => ({
      reminders: sortReminders(
        // Only the list response carries the agent, so keep the one we have.
        state.reminders.map((item) => (item.id === id ? { ...updated, agent: item.agent } : item))
      ),
    }));
  },

  setDone: async (token, id, done) => {
    const updated = await setReminderDone(token, id, done);
    set((state) => ({
      reminders: sortReminders(
        state.reminders.map((item) => (item.id === id ? { ...updated, agent: item.agent } : item))
      ),
    }));
  },

  remove: async (token, id) => {
    await deleteReminder(token, id);
    set((state) => ({ reminders: state.reminders.filter((reminder) => reminder.id !== id) }));
  },

  reset: () => set({ reminders: [], status: 'idle', isLoading: false, isComplete: false, error: null }),
}));
