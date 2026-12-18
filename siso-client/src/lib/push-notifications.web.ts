import type { DevicePushToken } from 'expo-notifications';

import { fetchWebPushKey, registerPushDevice } from '@/lib/notifications-api';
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

/**
 * Browser Web Push: a service worker (`public/sw.js`) shows the notifications, and the browser's
 * PushSubscription is registered with the backend, which encrypts and sends to it with VAPID.
 * Nothing here runs during the static export (no `window` there).
 */

const SERVICE_WORKER_URL = '/sw.js';

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof navigator !== 'undefined';
}

function supportsPush(): boolean {
  return (
    isBrowser() &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function isAppleMobile(): boolean {
  if (!isBrowser()) return false;
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support gives it away.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!supportsPush()) {
    return {
      permission: 'unsupported',
      // iOS/iPadOS only expose Web Push to sites added to the Home Screen (16.4+).
      hint: isAppleMobile()
        ? 'On iPhone and iPad, tap Share → Add to Home Screen, then open Siso from your Home Screen to turn on notifications.'
        : 'This browser does not support notifications.',
      canOpenSettings: false,
    };
  }
  const permission: PushPermission =
    Notification.permission === 'granted'
      ? 'granted'
      : Notification.permission === 'denied'
        ? 'denied'
        : 'undetermined';
  return {
    permission,
    hint:
      permission === 'denied'
        ? "Notifications are blocked for this site. Allow them in your browser's site settings, then reload."
        : undefined,
    canOpenSettings: false,
  };
}

let registrationPromise: Promise<ServiceWorkerRegistration> | null = null;

function serviceWorker(): Promise<ServiceWorkerRegistration> {
  registrationPromise ??= navigator.serviceWorker
    .register(SERVICE_WORKER_URL, { scope: '/' })
    .then(() => navigator.serviceWorker.ready)
    .catch((error: unknown) => {
      registrationPromise = null;
      throw error;
    });
  return registrationPromise;
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey;
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i]);
}

/** Subscription endpoint last sent to the server, per session. */
let registered: string | null = null;

async function register(sessionToken: string, force: boolean): Promise<void> {
  const publicKey = await fetchWebPushKey(sessionToken);
  if (!publicKey) {
    throw new Error('Web notifications are not set up on the server yet.');
  }
  const applicationServerKey = base64UrlToBytes(publicKey);
  const registration = await serviceWorker();

  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameKey(subscription, applicationServerKey)) {
    // Subscribed with an older server key: it can no longer be pushed to.
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey,
  });

  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error('The browser returned an incomplete push subscription.');
  }
  const key = `${sessionToken}|${json.endpoint}`;
  if (!force && registered === key) return;
  await registerPushDevice(sessionToken, {
    kind: 'web',
    subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } },
  });
  registered = key;
}

/** Must be called from a click: browsers only show the permission prompt for a user gesture. */
export async function enablePushNotifications(sessionToken: string): Promise<PushPermission> {
  const status = await getPushStatus();
  if (status.permission === 'unsupported' || status.permission === 'denied') {
    return status.permission;
  }
  const result =
    status.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (result !== 'granted') {
    return result === 'denied' ? 'denied' : 'undetermined';
  }
  await register(sessionToken, true);
  return 'granted';
}

/** Registers this browser without prompting, if notifications are already allowed. */
export async function syncPushRegistration(
  sessionToken: string,
  { force = false }: PushSyncOptions = {}
): Promise<void> {
  const status = await getPushStatus();
  if (status.permission === 'granted') {
    await register(sessionToken, force);
  }
}

type WorkerMessage = { type?: string; url?: unknown; notificationId?: unknown };

function onWorkerMessage(handler: (message: WorkerMessage) => void): () => void {
  if (!supportsPush()) return () => {};
  const listener = (event: MessageEvent) => {
    if (event.data && typeof event.data === 'object') handler(event.data as WorkerMessage);
  };
  navigator.serviceWorker.addEventListener('message', listener);
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}

/** Calls `onOpen` when a notification is clicked while the app is open in a tab. */
export function subscribeToNotificationOpens(onOpen: (open: NotificationOpen) => void): () => void {
  return onWorkerMessage((message) => {
    if (message.type !== 'siso:open') return;
    onOpen({
      url: isInternalPath(message.url) ? message.url : null,
      notificationId: typeof message.notificationId === 'string' ? message.notificationId : null,
    });
  });
}

/** Calls `onReceived` when a push arrives while the app is open. */
export function subscribeToNotificationsReceived(onReceived: () => void): () => void {
  return onWorkerMessage((message) => {
    if (message.type === 'siso:push') onReceived();
  });
}

/** Browsers do not rotate subscriptions in a way the page can observe. */
export function subscribeToPushTokenChanges(
  _onChange: (devicePushToken: DevicePushToken) => void
): () => void {
  return () => {};
}

/** App icon badge for installed web apps (Badging API), where supported. */
export function setAppBadgeCount(count: number): void {
  if (!isBrowser()) return;
  const nav = navigator as Navigator & {
    setAppBadge?: (count: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  const result = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
  void result?.catch(() => {});
}

/** Browsers have no page to send the user to; `PushStatus.hint` explains what to do. */
export function openNotificationSettings(): void {}
