import type { DateTimeFieldProps } from '@/components/date-time-field';
import { useThemePreference } from '@/context/theme-preference';
import { useTheme } from '@/hooks/use-theme';

/** "2026-12-30T07:30" on the browser's clock, the format of a `datetime-local` input. */
function toInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Picks a day and a time with the browser's own control. */
export function DateTimeField({ value, minimumDate, maximumDate, onChange }: DateTimeFieldProps) {
  const theme = useTheme();
  const { colorScheme } = useThemePreference();

  return (
    <input
      type="datetime-local"
      aria-label="Date and time"
      value={toInputValue(value)}
      min={toInputValue(minimumDate)}
      max={toInputValue(maximumDate)}
      onChange={(event) => {
        // Empty while a part of it is being typed or was cleared.
        const next = new Date(event.target.value);
        if (!Number.isNaN(next.getTime())) onChange(next);
      }}
      style={{
        alignSelf: 'flex-start',
        padding: '12px 16px',
        fontSize: 16,
        fontFamily: 'inherit',
        color: theme.text,
        colorScheme: colorScheme === 'dark' ? 'dark' : 'light',
        backgroundColor: theme.backgroundElement,
        border: `1px solid ${theme.backgroundSelected}`,
        borderRadius: 12,
      }}
    />
  );
}
