import type { AlarmStatus, SyncAlarms } from '@/lib/alarms.types';

export type { AlarmStatus, SetAlarm } from '@/lib/alarms.types';

/** A browser cannot ring once its tab is closed, so alarms only exist in the phone app. */
export const canRingAlarms = false;

export async function getAlarmStatus(): Promise<AlarmStatus> {
  return {
    permission: 'unsupported',
    hint: 'Alarms ring in the Siso phone app.',
    canShowFullScreen: false,
  };
}

export async function enableAlarms(_sessionToken: string): Promise<AlarmStatus> {
  return getAlarmStatus();
}

export function openAlarmSettings(): void {}

export function openFullScreenAlarmSettings(): void {}

export const syncAlarms: SyncAlarms = async () => [];

export async function cancelAllAlarms(): Promise<void> {}

export async function takeOpenedAlarm(): Promise<string | null> {
  return null;
}
