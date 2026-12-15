import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';

export const MAX_REMINDER_TITLE_LENGTH = 120;

export type ReminderRepeat = 'none' | 'daily' | 'weekly';
export type ReminderStatus = 'scheduled' | 'sent' | 'failed';

export type Reminder = {
  id: string;
  title: string;
  notes: string;
  /** ISO 8601 UTC time of the next (or last, once sent) email. */
  remindAt: string;
  repeat: ReminderRepeat;
  status: ReminderStatus;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReminderInput = {
  title?: string;
  notes?: string;
  remindAt?: string;
  repeat?: ReminderRepeat;
};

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

export async function listReminders(token: string): Promise<Reminder[]> {
  const response = await expectOk(
    await authFetch('/api/v1/reminders', { method: 'GET', headers: authHeaders(token) })
  );
  return ((await response.json()) as { reminders: Reminder[] }).reminders;
}

export async function createReminder(token: string, input: ReminderInput): Promise<Reminder> {
  const response = await expectOk(
    await authFetch('/api/v1/reminders', {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return ((await response.json()) as { reminder: Reminder }).reminder;
}

export async function deleteReminder(token: string, id: string): Promise<void> {
  await expectOk(
    await authFetch(`/api/v1/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}
