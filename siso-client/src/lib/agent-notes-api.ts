import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { AgentAppearance } from '@/lib/frog';

/**
 * Notes your AI agents write (docs/agents.md, "Agent notes"). You can read and delete them here;
 * only the agent changes them, when you ask it to in its chat.
 */
type AgentNoteBase = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** The agent that wrote it. */
  agent: AgentAppearance & { userId: string };
};

/** `preview` is the start of the note's Markdown. */
export type AgentNoteSummary = AgentNoteBase & { preview: string };
/** `content` is Markdown. */
export type AgentNote = AgentNoteBase & { content: string };

async function request(token: string, path: string, method: 'GET' | 'DELETE'): Promise<Response> {
  const response = await authFetch(`/api/v1/agent-notes${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new AuthApiError(await parseErrorMessage(response), response.status);
  }
  return response;
}

export async function listAgentNotes(token: string): Promise<AgentNoteSummary[]> {
  const response = await request(token, '', 'GET');
  return ((await response.json()) as { notes: AgentNoteSummary[] }).notes;
}

export async function getAgentNote(token: string, id: string): Promise<AgentNote> {
  const response = await request(token, `/${encodeURIComponent(id)}`, 'GET');
  return ((await response.json()) as { note: AgentNote }).note;
}

export async function deleteAgentNote(token: string, id: string): Promise<void> {
  await request(token, `/${encodeURIComponent(id)}`, 'DELETE');
}
