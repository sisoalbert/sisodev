import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
// Named imports: eslint-plugin-import cannot see these enums through the namespace re-exports.
import { AndroidImportance, IosAuthorizationStatus } from 'expo-notifications';
import { Linking, Platform } from 'react-native';

import { registerPushDevice } from '@/lib/notifications-api';
import {
  isInternalPath,
  type NotificationOpen,
  type PushPermission,
  type PushStatus,
  type PushSyncOptions,
} from '@/lib/push-notifications.types';

export { isInternalPath } from '@/lib/push-notifications.types';
export type {
  NotificationOpen,
  PushPermission,
  PushStatus,
  PushSyncOptions,
} from '@/lib/push-notifications.types';

// Notifications that arrive while the app is open are shown as banners too.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

/**
 * Android channels the backend sends to (`channelId` in lib/push.ts). Android fixes a channel's
 * vibration when it is first created, so installs from before 1.4.0 keep their old setting.
 */
async function ensureChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Promise.all([
    Notifications.setNotificationChannelAsync('default', {
      name: 'General',
      importance: AndroidImportance.HIGH,
      enableVibrate: true,
      vibrationPattern: [0, 250, 150, 250],
    }),
    Notifications.setNotificationChannelAsync('chat', {
      name: 'Messages',
      importance: AndroidImportance.HIGH,
      enableVibrate: true,
      vibrationPattern: [0, 250, 150, 250],
    }),
  ]);
}

function toPermission(settings: Notifications.NotificationPermissionsStatus): PushPermission {
  if (
    settings.granted ||
    settings.ios?.status === IosAuthorizationStatus.PROVISIONAL
  ) {
    return 'granted';
  }
  // Once refused on iOS (or "don't ask again" on Android) only the Settings app can allow it.
  return settings.status === 'denied' && !settings.canAskAgain ? 'denied' : 'undetermined';
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!Device.isDevice) {
    return {
      permission: 'unsupported',
      hint: 'Push notifications need a real phone, not a simulator.',
      canOpenSettings: false,
    };
  }
  const permission = toPermission(await Notifications.getPermissionsAsync());
  return {
    permission,
    hint: permission === 'denied' ? 'Allow notifications for Siso in Settings.' : undefined,
    canOpenSettings: true,
  };
}

/** Token last sent to the server, per session, so app starts don't re-register needlessly. */
let registered: string | null = null;
/** The registration running now: concurrent callers share it instead of starting another. */
let inFlight: Promise<void> | null = null;
/** After a failed registration (429 included) automatic attempts wait until this time. */
let retryNotBefore = 0;
const RETRY_COOLDOWN_MS = 60_000;

async function registerNow(
  sessionToken: string,
  force: boolean,
  devicePushToken: Notifications.DevicePushToken | undefined
): Promise<void> {
  const projectId =
    (Constants.expoConfig?.extra?.eas?.projectId as string | undefined) ??
    Constants.easConfig?.projectId;
  if (!projectId) {
    throw new Error('Missing EAS projectId in app config');
  }
  await ensureChannels();
  // Never call getDevicePushTokenAsync from a push-token listener: it fires the listener again.
  // Without `devicePushToken`, getExpoPushTokenAsync fetches it itself, so a listener must pass
  // the token its event carried.
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken });
  const key = `${sessionToken}|${token}`;
  if (!force && registered === key) return;
  await registerPushDevice(sessionToken, {
    kind: 'expo',
    token,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
  });
  registered = key;
}

async function register(
  sessionToken: string,
  { force = false, devicePushToken }: PushSyncOptions = {}
): Promise<void> {
  if (inFlight) return inFlight;
  // Only a deliberate request (the Enable button) may retry during the cooldown.
  if (!force && Date.now() < retryNotBefore) return;

  const run = registerNow(sessionToken, force, devicePushToken)
    .catch((error: unknown) => {
      retryNotBefore = Date.now() + RETRY_COOLDOWN_MS;
      throw error;
    })
    .finally(() => {
      inFlight = null;
    });
  inFlight = run;
  return run;
}

/**
 * Asks for permission (shows the system prompt if it was never answered) and registers this
 * device. Returns the resulting permission.
 */
export async function enablePushNotifications(sessionToken: string): Promise<PushPermission> {
  const status = await getPushStatus();
  if (status.permission === 'unsupported' || status.permission === 'denied') {
    return status.permission;
  }
  // Android 13+ only shows the permission prompt once a channel exists.
  await ensureChannels();
  const permission =
    status.permission === 'granted'
      ? 'granted'
      : toPermission(await Notifications.requestPermissionsAsync());
  if (permission === 'granted') {
    await register(sessionToken, { force: true });
  }
  return permission;
}

/** Registers this device without prompting, if notifications are already allowed. */
export async function syncPushRegistration(
  sessionToken: string,
  options: PushSyncOptions = {}
): Promise<void> {
  const status = await getPushStatus();
  if (status.permission === 'granted') {
    await register(sessionToken, options);
  }
}

/** Calls `onOpen` for a notification tapped now, or the one that launched the app. */
export function subscribeToNotificationOpens(onOpen: (open: NotificationOpen) => void): () => void {
  const handled = new Set<string>();
  const handle = (response: Notifications.NotificationResponse) => {
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = response.notification.request.identifier;
    if (handled.has(id)) return;
    handled.add(id);
    const data = response.notification.request.content.data ?? {};
    onOpen({
      url: isInternalPath(data.url) ? data.url : null,
      notificationId: typeof data.notificationId === 'string' ? data.notificationId : null,
    });
  };

  let active = true;
  void Notifications.getLastNotificationResponseAsync().then((response) => {
    if (active && response) {
      handle(response);
      void Notifications.clearLastNotificationResponseAsync();
    }
  });
  const subscription = Notifications.addNotificationResponseReceivedListener(handle);
  return () => {
    active = false;
    subscription.remove();
  };
}

/** Calls `onReceived` when a notification arrives while the app is in the foreground. */
export function subscribeToNotificationsReceived(onReceived: () => void): () => void {
  const subscription = Notifications.addNotificationReceivedListener(() => onReceived());
  return () => subscription.remove();
}

/**
 * Calls `onChange` with the new device token when the OS rotates it. The listener must not ask
 * for the device token again (that fires this listener again); hand the token on instead.
 */
export function subscribeToPushTokenChanges(
  onChange: (devicePushToken: Notifications.DevicePushToken) => void
): () => void {
  const subscription = Notifications.addPushTokenListener((devicePushToken) =>
    onChange(devicePushToken)
  );
  return () => subscription.remove();
}

export function setAppBadgeCount(count: number): void {
  void Notifications.setBadgeCountAsync(count).catch(() => {
    // Some Android launchers have no badges.
  });
}

export function openNotificationSettings(): void {
  void Linking.openSettings();
}
