import type { PushPermission } from '@/lib/push-notifications.types';
import type { Reminder } from '@/lib/reminders-api';

/** Shared contract of `alarms.ts` (iOS/Android) and `alarms.web.ts`. See docs/alarms.md. */

export type AlarmStatus = {
  /** `unsupported`: this device cannot ring alarms (see `hint`). */
  permission: PushPermission;
  /** Why alarms are unsupported or blocked, and what to do about it. */
  hint?: string;
  /** False when Android 14+ may only show a banner, not the full-screen alarm. It still rings. */
  canShowFullScreen: boolean;
};

/** An alarm this phone has set, for the time the server knows. */
export type SetAlarm = { id: string; remindAt: string };

export type AlarmSyncOptions = {
  /** The list has every reminder of the account, so alarms missing from it can be removed. */
  isComplete: boolean;
};

export type SyncAlarms = (
  reminders: readonly Reminder[],
  options: AlarmSyncOptions
) => Promise<SetAlarm[]>;
