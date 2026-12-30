import type { Reminder, ReminderNotify } from '@/lib/reminders-api';

/** "Tue, Dec 15, 9:00 AM" in the device's locale; empty for an invalid date. */
export function formatReminderTime(date: Date): string {
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

export type ReminderState = 'waiting' | 'upcoming' | 'done' | 'missed' | 'failed';

/** The section of the Automations tab a reminder belongs in. */
export function reminderState(reminder: Reminder): ReminderState {
  if (reminder.outcome === 'waiting') return 'waiting';
  // A repeating reminder that was answered is simply on its way to the next time.
  if (reminder.status === 'scheduled') return 'upcoming';
  if (reminder.status === 'failed') return 'failed';
  return reminder.outcome === 'missed' ? 'missed' : 'done';
}

export const REMINDER_STATE_LABEL: Record<ReminderState, string> = {
  waiting: 'Waiting for you',
  upcoming: 'Upcoming',
  done: 'Done',
  missed: 'Not done',
  failed: "Couldn't send",
};

export const NOTIFY_LABEL: Record<ReminderNotify, string> = {
  all: 'Email and push notification',
  push: 'Push notification',
  alarm: 'Alarm',
  email: 'Email',
};

/** When a reminder is due next, or what happened to it once it was sent. */
export function describeReminder(reminder: Reminder): string {
  const when = formatReminderTime(new Date(reminder.remindAt));
  const verb =
    reminder.delivery === 'chat' ? 'Posted' : reminder.notify === 'alarm' ? 'Went off' : 'Sent';
  const sent = `${verb} ${formatReminderTime(new Date(reminder.lastSentAt ?? reminder.remindAt))}`;
  switch (reminderState(reminder)) {
    case 'waiting':
      return reminder.followUpAt
        ? `Asks again ${formatReminderTime(new Date(reminder.followUpAt))}`
        : sent;
    case 'upcoming':
      return reminder.repeat === 'none' ? when : `Next: ${when}`;
    case 'done':
      return reminder.outcomeAt
        ? `Done ${formatReminderTime(new Date(reminder.outcomeAt))}`
        : sent;
    case 'missed':
      return `${sent}, no answer`;
    case 'failed':
      return `Could not be sent (${when})`;
  }
}
