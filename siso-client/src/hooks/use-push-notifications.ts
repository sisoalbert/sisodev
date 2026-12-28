import { type Href, router } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useSession } from '@/context/session';
import { hapticIncoming } from '@/lib/haptics';
import {
  setAppBadgeCount,
  subscribeToNotificationOpens,
  subscribeToNotificationsReceived,
  subscribeToPushTokenChanges,
  syncPushRegistration,
} from '@/lib/push-notifications';
import { useNotificationsStore } from '@/store/notifications-store';

function logPushError(error: unknown) {
  if (__DEV__) {
    console.warn('[push]', error instanceof Error ? error.message : error);
  }
}

/**
 * App-wide push wiring while signed in (mounted once in the root layout):
 * keeps this device registered, opens the screen a tapped notification points to (and marks it
 * read), keeps the unread count fresh, and mirrors it on the app icon badge.
 */
export function usePushNotifications() {
  const { session } = useSession();
  const unreadCount = useNotificationsStore((state) => state.unreadCount);

  useEffect(() => {
    if (!session) return;
    const store = () => useNotificationsStore.getState();

    syncPushRegistration(session).catch(logPushError);
    void store().refreshUnread(session);

    const offOpen = subscribeToNotificationOpens(({ url, notificationId }) => {
      if (notificationId) void store().markRead(session, notificationId);
      if (url) router.push(url as Href);
    });
    const offReceived = subscribeToNotificationsReceived(() => {
      hapticIncoming();
      // Reload the list if it has been opened, otherwise only the badge count.
      if (store().status === 'ready') void store().load(session);
      else void store().refreshUnread(session);
    });
    // Not forced and carrying the event's token: forcing, or letting Expo fetch the device token
    // again, re-fired this listener in an endless loop (48,958 refused registrations in a day).
    const offToken = subscribeToPushTokenChanges((devicePushToken) => {
      syncPushRegistration(session, { devicePushToken }).catch(logPushError);
    });
    // Notifications that arrived in the background change the count too.
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void store().refreshUnread(session);
    });

    return () => {
      offOpen();
      offReceived();
      offToken();
      appState.remove();
    };
  }, [session]);

  useEffect(() => {
    setAppBadgeCount(session ? unreadCount : 0);
  }, [session, unreadCount]);
}
