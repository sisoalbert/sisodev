import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { AgentColor } from '@/lib/frog';

// Keep in step with the backend limits (siso-backend/src/lib/validation.ts).
export const MIN_AGENT_HANDLE_LENGTH = 3;
export const MAX_AGENT_HANDLE_LENGTH = 20;
export const MAX_AGENT_NAME_LENGTH = 40;
export const MAX_AGENT_DESCRIPTION_LENGTH = 120;
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 2000;

export type Agent = {
  /** The agent's own user id: open a chat with it using `openDirectChat`. */
  userId: string;
  handle: string;
  name: string;
  description: string;
  color: AgentColor;
  eyes: number;
  createdAt: string;
};

export type AgentInput = {
  name: string;
  handle: string;
  description: string;
  instructions: string;
  color: AgentColor;
  eyes: number;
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

export async function listAgents(token: string): Promise<Agent[]> {
  const response = await expectOk(
    await authFetch('/api/v1/agents', { method: 'GET', headers: authHeaders(token) })
  );
  return ((await response.json()) as { agents: Agent[] }).agents;
}

export async function createAgent(token: string, input: AgentInput): Promise<Agent> {
  const response = await expectOk(
    await authFetch('/api/v1/agents', {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return ((await response.json()) as { agent: Agent }).agent;
}

export async function deleteAgent(token: string, userId: string): Promise<void> {
  await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}
