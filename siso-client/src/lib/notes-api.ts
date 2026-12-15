import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { NoteFormat } from '@/lib/canvas-note';

export type { NoteFormat } from '@/lib/canvas-note';

export const MAX_NOTE_TITLE_LENGTH = 120;
/** Server limit on `content`. A `canvas_v1` document counts its JSON, strokes included. */
export const MAX_NOTE_CONTENT_LENGTH = 250_000;
/** Plain text the summary endpoint accepts. */
export const MAX_SUMMARY_INPUT_LENGTH = 50_000;

export type NoteSummary = {
  id: string;
  title: string;
  /**
   * Plain text for the list: the first 200 characters of a Markdown note (markers included),
   * or the pages' typed text of a canvas note.
   */
  preview: string;
  /** Missing on servers older than canvas notes; treat as Markdown. */
  format?: NoteFormat;
  createdAt: string;
  updatedAt: string;
};

export type Note = {
  id: string;
  title: string;
  content: string;
  format?: NoteFormat;
  createdAt: string;
  updatedAt: string;
};

/** `format` describes `content` and is only sent with it (content alone means Markdown). */
export type NoteInput = { title?: string; content?: string; format?: NoteFormat };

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

export async function listNotes(token: string): Promise<NoteSummary[]> {
  const response = await expectOk(
    await authFetch('/api/v1/notes', { method: 'GET', headers: authHeaders(token) })
  );
  return ((await response.json()) as { notes: NoteSummary[] }).notes;
}

export async function createNote(token: string, input: NoteInput = {}): Promise<Note> {
  const response = await expectOk(
    await authFetch('/api/v1/notes', {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return ((await response.json()) as { note: Note }).note;
}

export async function getNote(token: string, id: string): Promise<Note> {
  const response = await expectOk(
    await authFetch(`/api/v1/notes/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { note: Note }).note;
}

export async function updateNote(token: string, id: string, input: NoteInput): Promise<Note> {
  const response = await expectOk(
    await authFetch(`/api/v1/notes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return ((await response.json()) as { note: Note }).note;
}

export async function deleteNote(token: string, id: string): Promise<void> {
  await expectOk(
    await authFetch(`/api/v1/notes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}
