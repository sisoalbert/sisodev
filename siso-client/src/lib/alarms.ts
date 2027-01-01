import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
// Types only: importing the package itself throws in a build that does not contain it.
import type {
  AlarmPermissionResponse,
  AlarmScheduleInput,
  AlarmWeekday,
  ScheduledAlarm,
} from 'react-native-alarm-scheduler';

import type { AlarmStatus, SetAlarm, SyncAlarms } from '@/lib/alarms.types';
import { enablePushNotifications } from '@/lib/push-notifications';
import type { Reminder } from '@/lib/reminders-api';

export type { AlarmStatus, SetAlarm } from '@/lib/alarms.types';

/**
 * Alarms that ring like the phone's own (docs/alarms.md). The system keeps them (AlarmKit on
 * iOS 26+, AlarmManager and a foreground service on Android), so they ring on time with the app
 * closed, the phone offline or after a restart. No JavaScript has to run in the background.
 */
type AlarmSchedulerModule = typeof import('react-native-alarm-scheduler').default;

const AlarmScheduler = requireOptionalNativeModule<AlarmSchedulerModule>('AlarmScheduler');

export const canRingAlarms = true;

/** Bundled by the `expo-notifications` plugin (`sounds` in app.json); see lib/alarm-sound.ts. */
const SOUND_FILE = 'alarm.wav';
/** How long an unanswered alarm rings on Android; iOS decides for itself. */
const MAX_RING_SECONDS = 5 * 60;
/** An alarm that went off this recently may still be ringing. */
const RINGING_WINDOW_MS = 10 * 60_000;
const MINUTE_MS = 60_000;
const EVERY_DAY: AlarmWeekday[] = [1, 2, 3, 4, 5, 6, 7];

// ---------------------------------------------------------------------------
// Permission
// ---------------------------------------------------------------------------

function toStatus(response: AlarmPermissionResponse): AlarmStatus {
  const canShowFullScreen = response.canUseFullScreenIntent !== false;
  if (response.status === 'unavailable') {
    return {
      permission: 'unsupported',
      hint: 'Alarms need iOS 26 or later.',
      canShowFullScreen,
    };
  }
  if (response.canScheduleExactAlarms) {
    return { permission: 'granted', canShowFullScreen };
  }
  // iOS only asks once. Android has no prompt: asking opens its "Alarms & reminders" setting.
  return Platform.OS === 'ios' && response.status === 'denied'
    ? { permission: 'denied', hint: 'Allow alarms for Siso in Settings.', canShowFullScreen }
    : { permission: 'undetermined', canShowFullScreen };
}

export async function getAlarmStatus(): Promise<AlarmStatus> {
  if (!AlarmScheduler) {
    return {
      permission: 'unsupported',
      hint: 'Update Siso to the latest version to use alarms.',
      canShowFullScreen: false,
    };
  }
  return toStatus(await AlarmScheduler.getPermissionsAsync());
}

/**
 * Asks for what an alarm needs. On Android this opens a settings page and returns before the user
 * has answered there, so read the status again when the app is back in the foreground.
 */
export async function enableAlarms(sessionToken: string): Promise<AlarmStatus> {
  if (!AlarmScheduler) return getAlarmStatus();
  if (Platform.OS === 'android') {
    // The ringing alarm is a notification too: without this its Stop button may not show.
    await enablePushNotifications(sessionToken).catch(() => {});
  }
  return toStatus(await AlarmScheduler.requestPermissionsAsync());
}

export function openAlarmSettings(): void {
  void AlarmScheduler?.openAlarmSettingsAsync().catch(() => {});
}

/** Android 14+: where the user lets Siso take over the lock screen while an alarm rings. */
export function openFullScreenAlarmSettings(): void {
  if (Platform.OS !== 'android') return;
  void AlarmScheduler?.openFullScreenIntentSettingsAsync().catch(() => {});
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

type WallClock = { year: number; month: number; day: number; hour: number; minute: number };

/** The time on the clock at `ms`, in `timeZone` or else in the phone's own zone. */
function wallClock(ms: number, timeZone: string | null): WallClock {
  const date = new Date(ms);
  if (timeZone) {
    try {
      const values: Record<string, number> = {};
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).formatToParts(date);
      for (const part of parts) {
        if (part.type !== 'literal') values[part.type] = Number(part.value);
      }
      const { year, month, day, hour, minute } = values;
      if ([year, month, day, hour, minute].every(Number.isFinite)) {
        return { year, month, day, hour: hour % 24, minute };
      }
    } catch {
      // A zone this phone does not know: use its own.
    }
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

/** 1 is Monday, 7 is Sunday. */
function weekdayOf(date: Date): AlarmWeekday {
  return (date.getDay() || 7) as AlarmWeekday;
}

/** The next time after `now` that it is `weekday` at this time on the phone's clock. */
function nextTime(weekday: AlarmWeekday, hour: number, minute: number, now: number): number {
  const date = new Date(now);
  date.setHours(hour, minute, 0, 0);
  while (weekdayOf(date) !== weekday || date.getTime() <= now) {
    date.setDate(date.getDate() + 1);
    // Again, in case the day before had no such time (a clock change).
    date.setHours(hour, minute, 0, 0);
  }
  return date.getTime();
}

type AlarmPlan = {
  input: AlarmScheduleInput;
  /** Changes whenever the alarm in the system has to be replaced. */
  signature: string;
  /** Epoch ms of the first ring. */
  start: number;
};

function planAlarm(reminder: Reminder, now: number): AlarmPlan | null {
  const at = Date.parse(reminder.remindAt);
  if (reminder.notify !== 'alarm' || reminder.status !== 'scheduled' || Number.isNaN(at)) {
    return null;
  }

  let clock: WallClock;
  let start = at;
  let weekdays: AlarmWeekday[] = [];
  if (reminder.repeat === 'none') {
    if (at <= now) return null;
    clock = wallClock(at, null);
  } else {
    // A 7:00 alarm stays at 7:00 on the phone's clock, also after travelling. The server falls
    // back to UTC when it does not know the zone, which nobody means by "7:00".
    clock = wallClock(at, reminder.timezone === 'UTC' ? null : reminder.timezone);
    const first = new Date(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute);
    start = first.getTime();
    weekdays = reminder.repeat === 'daily' ? EVERY_DAY : [weekdayOf(first)];
    if (Platform.OS === 'ios') {
      // AlarmKit cannot start a repeat later, so leave out days that would ring before the first
      // time. With none left it rings once. The next sync, after that ring, sets the full repeat.
      weekdays = weekdays.filter(
        (day) => nextTime(day, clock.hour, clock.minute, now) >= start - MINUTE_MS
      );
      if (weekdays.length === 0 && start <= now) return null;
    }
  }

  const { hour, minute } = clock;
  const isRepeating = weekdays.length > 0;
  const signature = JSON.stringify([
    reminder.title,
    hour,
    minute,
    weekdays,
    isRepeating ? null : start,
  ]);
  return {
    signature,
    start,
    input: {
      id: reminder.id,
      hour,
      minute,
      title: reminder.title,
      weekdays,
      // On iOS a repeat has no start date (see above).
      timestamp: start > now && (!isRepeating || Platform.OS === 'android') ? start : undefined,
      ios: {
        soundName: SOUND_FILE,
        stopButtonTitle: 'Stop',
        metadata: { signature },
      },
      android: {
        soundName: SOUND_FILE,
        alertBody: 'Siso reminder',
        stopButtonTitle: 'Stop',
        secondaryButtonTitle: 'Open Siso',
        maxRingDurationSeconds: MAX_RING_SECONDS,
        metadata: { signature },
      },
    },
  };
}

function isUpToDate(existing: ScheduledAlarm | undefined, plan: AlarmPlan, now: number): boolean {
  if (!existing || existing.metadata?.signature !== plan.signature) return false;
  // Android: the same daily time, but moved to start on another day.
  const movedStart =
    Platform.OS === 'android' &&
    plan.start > now &&
    Math.abs(existing.timestamp - plan.start) > MINUTE_MS;
  return !movedStart;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/** One change at a time: two syncs reading the same old list would undo each other. */
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/**
 * Makes the alarms in the phone's system match the reminders, and returns the ones that are set.
 * Alarms that did not change are left alone, so this is cheap to call after every load.
 */
export const syncAlarms: SyncAlarms = (reminders, { isComplete }) =>
  enqueue(async () => {
    if (!AlarmScheduler) return [];
    const now = Date.now();
    const isAllowed = (await getAlarmStatus()).permission === 'granted';
    const existing = new Map(
      (await AlarmScheduler.getScheduledAlarmsAsync()).map((alarm) => [alarm.id, alarm])
    );

    const set: SetAlarm[] = [];
    const wanted = new Set<string>();
    for (const reminder of reminders) {
      const plan = planAlarm(reminder, now);
      if (!plan) continue;
      wanted.add(reminder.id);
      if (!isAllowed) continue;
      try {
        if (!isUpToDate(existing.get(reminder.id), plan, now)) {
          await AlarmScheduler.scheduleAlarmAsync(plan.input);
        }
        set.push({ id: reminder.id, remindAt: reminder.remindAt });
      } catch (error) {
        // Not reported as set, so the server sends a push for it instead.
        if (__DEV__) console.warn('[alarms]', error instanceof Error ? error.message : error);
      }
    }

    if (isComplete) {
      const byId = new Map(reminders.map((reminder) => [reminder.id, reminder]));
      for (const alarm of existing.values()) {
        if (wanted.has(alarm.id)) continue;
        const reminder = byId.get(alarm.id);
        const age = now - alarm.timestamp;
        const mayBeRinging =
          reminder?.notify === 'alarm' &&
          reminder.outcome !== 'done' &&
          age >= 0 &&
          age < RINGING_WINDOW_MS;
        // Cancelling also silences it, and opening the app is not an answer.
        if (!mayBeRinging) await AlarmScheduler.cancelAlarmAsync(alarm.id);
      }
    }
    return set;
  });

/** After signing out: the next person on this phone must not hear someone else's alarms. */
export function cancelAllAlarms(): Promise<void> {
  return enqueue(async () => {
    if (!AlarmScheduler) return;
    for (const alarm of await AlarmScheduler.getScheduledAlarmsAsync()) {
      await AlarmScheduler.cancelAlarmAsync(alarm.id);
    }
  });
}

/**
 * The alarm the user has just opened the app from, once. On iOS that is its Stop button (AlarmKit
 * opens the app); on Android its Open button, which keeps ringing until the app says it is done.
 */
export async function takeOpenedAlarm(): Promise<string | null> {
  if (!AlarmScheduler) return null;
  try {
    const action = await AlarmScheduler.getPendingNativeAlarmHandoffAsync();
    if (!action) return null;
    await AlarmScheduler.clearPendingNativeAlarmHandoffAsync();
    if (Date.now() - action.timestamp > RINGING_WINDOW_MS) return null;
    if (Platform.OS === 'android') {
      // Android also records the ring itself (`trigger`) and Stop, which do not open the app.
      if (action.trigger || action.action !== 'secondaryOpen') return null;
      await AlarmScheduler.completeNativeAlarmAsync(action.alarmId);
    }
    return action.alarmId.toLowerCase();
  } catch {
    return null;
  }
}
