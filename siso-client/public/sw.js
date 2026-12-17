/* Siso web service worker: shows Web Push notifications and opens the app when one is tapped.
 * Served from /sw.js (scope "/"). It has no fetch handler, so it never caches or intercepts
 * requests. The push payload is JSON from siso-backend `lib/push.ts`:
 * { title, body, url, tag, notificationId, badge }. See docs/notifications.md. */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }

  event.waitUntil(
    (async () => {
      await self.registration.showNotification(data.title || 'Siso', {
        body: data.body || '',
        // One notification per tag: a chat's newer message replaces the older one.
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: { url: data.url || '/', notificationId: data.notificationId || null },
      });

      if (typeof data.badge === 'number' && 'setAppBadge' in navigator) {
        try {
          await navigator.setAppBadge(data.badge);
        } catch {
          // Badging is optional (installed apps only).
        }
      }

      // Open tabs refresh their unread count.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        client.postMessage({ type: 'siso:push', notificationId: data.notificationId || null });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, notificationId } = event.notification.data || {};

  event.waitUntil(
    (async () => {
      // Only ever open pages of this site.
      const target = new URL(url || '/', self.location.origin);
      if (target.origin !== self.location.origin) return;
      const path = target.pathname + target.search;

      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (existing) {
        await existing.focus();
        // The app navigates in place (no reload) and marks the notification read.
        existing.postMessage({ type: 'siso:open', url: path, notificationId: notificationId || null });
        return;
      }
      await self.clients.openWindow(path);
    })()
  );
});
