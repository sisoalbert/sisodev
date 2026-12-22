/**
 * Small IANA time zone helpers on top of Intl (no library: workerd ships full ICU data).
 * Times are epoch milliseconds; "local" means wall-clock time in the given zone.
 */

export const DEFAULT_TIME_ZONE = "UTC";
const MAX_TIME_ZONE_LENGTH = 64;

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TIME_ZONE_LENGTH) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall-clock date and time at `ms` in `timeZone`. */
export function localParts(ms: number, timeZone: string): LocalParts {
  const values: Record<string, number> = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour === 24 ? 0 : values.hour,
    minute: values.minute,
    second: values.second,
  };
}

/** How far `timeZone` is ahead of UTC at `ms`, in milliseconds. */
function offsetAt(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a wall-clock time happens in `timeZone`. Day and month overflow is normalised
 * (day 32 is the 1st of the next month). A time skipped by a DST change resolves to the
 * instant one offset later (02:30 on a spring-forward night becomes 03:30).
 */
export function zonedTimeToUtc(
  local: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string
): number {
  const guess = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const firstOffset = offsetAt(guess, timeZone);
  let result = guess - firstOffset;
  const secondOffset = offsetAt(result, timeZone);
  if (secondOffset !== firstOffset) {
    result = guess - secondOffset;
  }
  return result;
}

/**
 * The same wall-clock time `days` calendar days later in `timeZone` (DST-safe). Seconds and
 * milliseconds are kept (zone offsets are whole minutes).
 */
export function addLocalDays(ms: number, days: number, timeZone: string): number {
  const p = localParts(ms, timeZone);
  const withinMinute = ((ms % 60_000) + 60_000) % 60_000;
  return (
    zonedTimeToUtc(
      { year: p.year, month: p.month, day: p.day + days, hour: p.hour, minute: p.minute },
      timeZone
    ) + withinMinute
  );
}

/** e.g. "Sat 19 Dec 2026, 15:00" in the zone's local time. */
export function formatLocal(ms: number, timeZone: string): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
  return text.replace(" at ", ", ");
}

/** e.g. "2026-12-19 (Saturday) 14:05", the form the model is given as "now". */
export function describeLocalNow(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(
    new Date(ms)
  );
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} (${weekday}) ${pad(p.hour)}:${pad(p.minute)}`;
}

/** Calendar days from today to `ms` in `timeZone`: 0 is today, 1 tomorrow, -1 yesterday. */
export function localDayOffset(ms: number, nowMs: number, timeZone: string): number {
  const day = (at: number) => {
    const p = localParts(at, timeZone);
    return Date.UTC(p.year, p.month - 1, p.day);
  };
  return Math.round((day(ms) - day(nowMs)) / 86_400_000);
}

/** `formatLocal` with the day named when it is close, e.g. "tomorrow, Sat 19 Dec 2026, 15:00". */
export function formatLocalRelative(ms: number, nowMs: number, timeZone: string): string {
  const names: Record<number, string> = { [-1]: "yesterday", 0: "today", 1: "tomorrow" };
  const name = names[localDayOffset(ms, nowMs, timeZone)];
  return name ? `${name}, ${formatLocal(ms, timeZone)}` : formatLocal(ms, timeZone);
}

/**
 * Yesterday, today and the next 7 days as "- today: 2026-12-19 (Saturday)" lines, so a model
 * reads dates off a list instead of working them out.
 */
export function describeCalendar(nowMs: number, timeZone: string): string {
  const today = localParts(nowMs, timeZone);
  const names: Record<number, string> = { [-1]: "yesterday", 0: "today", 1: "tomorrow" };
  const lines: string[] = [];
  for (let offset = -1; offset <= 7; offset += 1) {
    // Noon UTC of the calendar day: only the date matters here, so no zone conversion.
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + offset, 12));
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(day);
    lines.push(`- ${names[offset] ?? `in ${offset} days`}: ${day.toISOString().slice(0, 10)} (${weekday})`);
  }
  return lines.join("\n");
}
