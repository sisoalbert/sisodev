import type { DevicePushToken } from 'expo-notifications';

/**
 * Shared contract of `push-notifications.ts` (iOS/Android, Expo push) and
 * `push-notifications.web.ts` (browser Web Push). See docs/notifications.md.
 */

/** `unsupported`: this device or browser cannot receive push (see `PushStatus.hint`). */
export type PushPermission = 'granted' | 'denied' | 'undetermined' | 'unsupported';

export type PushStatus = {
  permission: PushPermission;
  /** Why push is unsupported or blocked, and what to do about it. */
  hint?: string;
  /** Whether `openNotificationSettings` can take the user to a place to allow notifications. */
  canOpenSettings: boolean;
};

/**
 * Options of `syncPushRegistration`. `devicePushToken` is the token a push-token-change event
 * delivered: native passes it on to `getExpoPushTokenAsync` so that never asks the OS for the
 * device token again (which would fire the change listener again and loop). The browser ignores it.
 */
export type PushSyncOptions = {
  force?: boolean;
  devicePushToken?: DevicePushToken;
};

/** A tapped notification: the in-app path to open and the list entry to mark read. */
export type NotificationOpen = {
  url: string | null;
  notificationId: string | null;
};

/** Only in-app paths are ever opened from a notification (no other sites, no schemes). */
export function isInternalPath(url: unknown): url is string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') && !url.includes('\\');
}
