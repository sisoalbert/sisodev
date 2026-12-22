import type { Reminder } from '@/lib/reminders-api';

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

/** When a reminder is due next, or what happened to it once it is done. */
export function describeReminder(reminder: Reminder): string {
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
