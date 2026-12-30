import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { AgentColor } from '@/lib/frog';

export const MAX_REMINDER_TITLE_LENGTH = 120;
export const MAX_REMINDER_NOTES_LENGTH = 1000;

export type ReminderRepeat = 'none' | 'daily' | 'weekly';
export type ReminderStatus = 'scheduled' | 'sent' | 'failed';
/** What came of the latest time it was sent; null before that. */
export type ReminderOutcome = 'waiting' | 'done' | 'missed';
/** `email`: created here and emailed. `chat`: set by an agent and posted into its chat. */
export type ReminderDelivery = 'email' | 'chat';
/** The notification types to pick from. */
export type ReminderNotifyChoice = 'push' | 'alarm' | 'email';
/** `all`: email and push, for reminders from before there was a choice. */
export type ReminderNotify = ReminderNotifyChoice | 'all';

export type Reminder = {
  id: string;
  title: string;
  notes: string;
  /** ISO 8601 UTC time of the next (or last, once sent) reminder. */
  remindAt: string;
  repeat: ReminderRepeat;
  status: ReminderStatus;
  lastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
  delivery: ReminderDelivery;
  /** How it reaches you when `delivery` is `email`. This and the next are missing from an older server. */
  notify?: ReminderNotify;
  /** A phone has this alarm set. Without one the server sends a push instead. */
  alarmSet?: boolean;
  /** The agent chat a chat reminder is posted into. */
  conversationId: string | null;
  agentUserId: string | null;
  /** IANA time zone repeats keep their local time in. */
  timezone: string;
  /** This and the next four are missing from a server older than done / not done. */
  outcome?: ReminderOutcome | null;
  outcomeAt?: string | null;
  /** When the agent asks again, while a chat reminder waits for an answer. */
  followUpAt?: string | null;
  /** Earlier times of a repeating reminder that were done, or not. */
  doneCount?: number;
  missedCount?: number;
  /** The agent that posts a chat reminder, for its avatar (only in the list response). */
  agent?: { name: string; color: AgentColor; eyes: number } | null;
};

export type ReminderInput = {
  title?: string;
  notes?: string;
  remindAt?: string;
  repeat?: ReminderRepeat;
  notify?: ReminderNotifyChoice;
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

/** Changes only the given fields. A new `remindAt` also schedules a finished reminder again. */
export async function updateReminder(
  token: string,
  id: string,
  input: ReminderInput
): Promise<Reminder> {
  const response = await expectOk(
    await authFetch(`/api/v1/reminders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return ((await response.json()) as { reminder: Reminder }).reminder;
}

/** Marks a reminder as done, or opens it again. */
export async function setReminderDone(token: string, id: string, done: boolean): Promise<Reminder> {
  const response = await expectOk(
    await authFetch(`/api/v1/reminders/${encodeURIComponent(id)}/outcome`, {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify({ done }),
    })
  );
  return ((await response.json()) as { reminder: Reminder }).reminder;
}

/** Tells the server every alarm this phone has set; it pushes the ones no phone has. */
export async function reportSetAlarms(
  token: string,
  alarms: { id: string; remindAt: string }[]
): Promise<void> {
  await expectOk(
    await authFetch('/api/v1/reminders/alarms', {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify({ alarms }),
    })
  );
}

/** The device's IANA time zone, or null when the runtime cannot tell. */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 ? zone : null;
  } catch {
    return null;
  }
}

/** Saves the device's time zone so agents schedule reminders in local time. */
export async function saveTimeZone(token: string, timezone: string): Promise<void> {
  await expectOk(
    await authFetch('/api/v1/users/me/timezone', {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify({ timezone }),
    })
  );
}

export async function deleteReminder(token: string, id: string): Promise<void> {
  await expectOk(
    await authFetch(`/api/v1/reminders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}
