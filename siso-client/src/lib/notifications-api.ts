import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';

export type NotificationType = 'chat' | 'reminder' | 'system';

export type AppNotification = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  /** In-app path opened on tap, e.g. `/chat/<id>`. */
  url: string | null;
  /** How many events this entry stands for (a chat's messages collapse into one entry). */
  count: number;
  createdAt: string;
  readAt: string | null;
};

export type NotificationsPage = {
  notifications: AppNotification[];
  unreadCount: number;
  nextCursor: string | null;
};

/** What a device registers: an Expo push token, or a browser `PushSubscription#toJSON()`. */
export type PushDeviceRegistration =
  | { kind: 'expo'; token: string; platform: 'ios' | 'android' }
  | {
      kind: 'web';
      subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
    };

const BASE = '/api/v1/notifications';

function authHeaders(token: string, json = false): Record<string, string> {
  return json
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    : { Authorization: `Bearer ${token}` };
}

async function expectOk(response: Response): Promise<Response> {
  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
  return response;
}

export async function listNotifications(
  token: string,
  cursor?: string | null
): Promise<NotificationsPage> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const response = await expectOk(
    await authFetch(`${BASE}${query}`, { method: 'GET', headers: authHeaders(token) })
  );
  return (await response.json()) as NotificationsPage;
}

export async function fetchUnreadCount(token: string): Promise<number> {
  const response = await expectOk(
    await authFetch(`${BASE}/unread-count`, { method: 'GET', headers: authHeaders(token) })
  );
  return ((await response.json()) as { unreadCount: number }).unreadCount;
}

export async function markNotificationRead(
  token: string,
  id: string
): Promise<{ notification: AppNotification; unreadCount: number }> {
  const response = await expectOk(
    await authFetch(`${BASE}/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: authHeaders(token),
    })
  );
  return (await response.json()) as { notification: AppNotification; unreadCount: number };
}

export async function markAllNotificationsRead(token: string): Promise<void> {
  await expectOk(
    await authFetch(`${BASE}/read-all`, { method: 'POST', headers: authHeaders(token) })
  );
}

export async function deleteNotification(token: string, id: string): Promise<void> {
  await expectOk(
    await authFetch(`${BASE}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}

export async function clearNotifications(token: string): Promise<void> {
  await expectOk(await authFetch(BASE, { method: 'DELETE', headers: authHeaders(token) }));
}

/** Sends a test notification to every device of this account; returns how many it reached. */
export async function sendTestNotification(
  token: string
): Promise<{ notification: AppNotification; delivered: number }> {
  const response = await expectOk(
    await authFetch(`${BASE}/test`, { method: 'POST', headers: authHeaders(token) })
  );
  return (await response.json()) as { notification: AppNotification; delivered: number };
}

/** The VAPID public key browsers subscribe with, or null when web push is not configured. */
export async function fetchWebPushKey(token: string): Promise<string | null> {
  const response = await expectOk(
    await authFetch(`${BASE}/web-push-key`, { method: 'GET', headers: authHeaders(token) })
  );
  return ((await response.json()) as { publicKey: string | null }).publicKey;
}

export async function registerPushDevice(
  token: string,
  device: PushDeviceRegistration
): Promise<void> {
  await expectOk(
    await authFetch(`${BASE}/devices`, {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(device),
    })
  );
}

/** `deviceToken` is the Expo push token or the web push endpoint. */
export async function unregisterPushDevice(token: string, deviceToken: string): Promise<void> {
  await expectOk(
    await authFetch(`${BASE}/devices`, {
      method: 'DELETE',
      headers: authHeaders(token, true),
      body: JSON.stringify({ token: deviceToken }),
    })
  );
}
