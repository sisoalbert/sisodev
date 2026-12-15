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
