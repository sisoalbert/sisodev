import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';

/** A device this account is signed in on. */
export type Connection = {
  id: string;
  /** Device model, or the browser and system (e.g. "Chrome on macOS"). */
  name: string;
  platform: 'ios' | 'android' | 'web' | 'unknown';
  /** The device making the request. */
  current: boolean;
  pushEnabled: boolean;
  createdAt: string;
  /** Updated at most hourly. */
  lastSeenAt: string;
};

const BASE = '/api/v1/auth/sessions';

export async function listConnections(token: string): Promise<Connection[]> {
  const response = await authFetch(BASE, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
  return ((await response.json()) as { sessions: Connection[] }).sessions;
}

/** Signs another device out. */
export async function revokeConnection(token: string, id: string): Promise<void> {
  const response = await authFetch(`${BASE}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  // 404: it was already signed out, which is what was asked for.
  if (!response.ok && response.status !== 404) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
}
