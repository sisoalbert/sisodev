import { AuthApiError, authFetch, parseErrorMessage } from '@/lib/auth-api';
import type { AgentColor } from '@/lib/frog';

// Keep in step with the backend limits (siso-backend/src/lib/validation.ts).
export const MIN_AGENT_HANDLE_LENGTH = 3;
export const MAX_AGENT_HANDLE_LENGTH = 20;
export const MAX_AGENT_NAME_LENGTH = 40;
export const MAX_AGENT_DESCRIPTION_LENGTH = 120;
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 2000;
/** Matches `MAX_AGENTS_PER_USER` in siso-backend/src/lib/agents.ts. */
export const MAX_AGENTS_PER_USER = 10;

export type Agent = {
  /** The agent's own user id: open a chat with it using `openDirectChat`. */
  userId: string;
  handle: string;
  name: string;
  description: string;
  color: AgentColor;
  eyes: number;
  /** The AI model it replies with: an `AgentModel` id. */
  model: string;
  createdAt: string;
};

export type AgentInput = {
  name: string;
  handle: string;
  description: string;
  instructions: string;
  color: AgentColor;
  eyes: number;
  /** Left out, the server picks its default model. */
  model?: string;
};

/** A model you can pick for an agent. The server owns the list, so it can change without an app update. */
export type AgentModel = {
  id: string;
  name: string;
  maker: string;
  /** The `AgentModelTier` it is listed under. */
  tier: string;
  description: string;
};

/** A section of the model picker. */
export type AgentModelTier = { id: string; label: string };

export type AgentModelList = {
  tiers: AgentModelTier[];
  models: AgentModel[];
  defaultModel: string;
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

export async function listAgentModels(token: string): Promise<AgentModelList> {
  const response = await expectOk(
    await authFetch('/api/v1/agents/models', { method: 'GET', headers: authHeaders(token) })
  );
  return (await response.json()) as AgentModelList;
}

/** The monthly limit your agents share. */
export type AiQuota = {
  limitCents: number;
  /** USD spent this month; can end slightly above the limit. */
  spent: number;
  /** The day it starts again, e.g. `1 January`. */
  resetsOn: string;
};

export async function getAiQuota(token: string): Promise<AiQuota> {
  const response = await expectOk(
    await authFetch('/api/v1/agents/quota', { method: 'GET', headers: authHeaders(token) })
  );
  return (await response.json()) as AiQuota;
}

/** Changes the model an agent replies with, from its next reply. */
export async function setAgentModel(token: string, userId: string, model: string): Promise<string> {
  const response = await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}/model`, {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify({ model }),
    })
  );
  return ((await response.json()) as { model: string }).model;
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

export type AgentRunSummary = {
  id: string;
  trigger: 'reply' | 'reminder';
  startedAt: string;
  durationMs: number;
  outcome: 'ok' | 'fallback' | 'rate_limited' | 'limit_reached' | 'not_configured' | 'error';
  modelCalls: number;
  /** The model that wrote the reply; null when none answered. */
  model: string | null;
  /** `label` is set for connected MCP tools ("Search issues · Linear"). */
  tools: { name: string; ok: boolean; label?: string }[];
};

export type AgentDetails = {
  agent: Agent & { instructions: string; memory: string };
  environment: {
    provider: string;
    model: string;
    modelName: string;
    /** Tokens the model can read at once; missing on older servers. */
    contextWindow?: number;
    ready: boolean;
    timeZone: string;
    historyMessages: number;
    maxModelCalls: number;
    maxMemoryLength: number;
  };
  capabilities: { name: string; uses: number }[];
  /** Totals for the last `days` days. */
  usage: {
    days: number;
    runs: number;
    modelCalls: number;
    toolCalls: number;
    toolErrors: number;
    fallbacks: number;
    remindersPosted: number;
  };
  /** MCP servers linked to this agent; missing on servers older than connected tools. */
  mcpServers?: { id: string; name: string; enabled: boolean; enabledTools: number }[];
  scheduledReminders: number;
  /** Notes the agent has written; missing on servers older than agent notes. */
  noteCount?: number;
  /** Newest first. */
  runs: AgentRunSummary[];
};

/** Everything you can see about one of your agents (chat details page). */
export async function getAgentDetails(token: string, userId: string): Promise<AgentDetails> {
  const response = await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}`, {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return (await response.json()) as AgentDetails;
}

/** Matches `MAX_MEMORY_LENGTH` in siso-backend/src/lib/agent-memory.ts. */
export const MAX_AGENT_MEMORY_LENGTH = 4000;

/** The agent's memory: facts about you it keeps between chats, one bullet per line. */
export async function getAgentMemory(token: string, userId: string): Promise<string> {
  const response = await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}/memory`, {
      method: 'GET',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { memory: string }).memory;
}

/** Replaces the agent's memory with your edited text; an empty string clears it. */
export async function saveAgentMemory(token: string, userId: string, memory: string): Promise<string> {
  const response = await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}/memory`, {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify({ memory }),
    })
  );
  return ((await response.json()) as { memory: string }).memory;
}

/** An MCP server linked to one agent. The server never sends its URL or token back. */
export type AgentMcpServer = {
  id: string;
  name: string;
  host: string;
  enabled: boolean;
  /** `readOnly` is what the MCP server says about the tool. */
  tools: { name: string; description: string; readOnly: boolean; enabled: boolean }[];
  createdAt: string;
};

export type AgentMcpList = {
  servers: AgentMcpServer[];
  maxServers: number;
  /** Most tools allowed per server. */
  maxEnabledTools: number;
};

function mcpPath(userId: string, serverId?: string): string {
  const base = `/api/v1/agents/${encodeURIComponent(userId)}/mcp`;
  return serverId ? `${base}/${encodeURIComponent(serverId)}` : base;
}

export async function listAgentMcpServers(token: string, userId: string): Promise<AgentMcpList> {
  const response = await expectOk(
    await authFetch(mcpPath(userId), { method: 'GET', headers: authHeaders(token) })
  );
  return (await response.json()) as AgentMcpList;
}

/** Connects to the server and saves it when that works. */
export async function addAgentMcpServer(
  token: string,
  userId: string,
  input: { url: string; name: string; token: string }
): Promise<{ server: AgentMcpServer; skippedTools: number }> {
  const response = await expectOk(
    await authFetch(mcpPath(userId), {
      method: 'POST',
      headers: authHeaders(token, true),
      body: JSON.stringify(input),
    })
  );
  return (await response.json()) as { server: AgentMcpServer; skippedTools: number };
}

/** `enabledTools` is the whole new list of allowed tools. */
export async function updateAgentMcpServer(
  token: string,
  userId: string,
  serverId: string,
  change: { enabled?: boolean; enabledTools?: string[] }
): Promise<AgentMcpServer> {
  const response = await expectOk(
    await authFetch(mcpPath(userId, serverId), {
      method: 'PATCH',
      headers: authHeaders(token, true),
      body: JSON.stringify(change),
    })
  );
  return ((await response.json()) as { server: AgentMcpServer }).server;
}

/** Reads the server's tool list again. */
export async function refreshAgentMcpServer(
  token: string,
  userId: string,
  serverId: string
): Promise<AgentMcpServer> {
  const response = await expectOk(
    await authFetch(`${mcpPath(userId, serverId)}/refresh`, {
      method: 'POST',
      headers: authHeaders(token),
    })
  );
  return ((await response.json()) as { server: AgentMcpServer }).server;
}

export async function deleteAgentMcpServer(
  token: string,
  userId: string,
  serverId: string
): Promise<void> {
  await expectOk(
    await authFetch(mcpPath(userId, serverId), { method: 'DELETE', headers: authHeaders(token) })
  );
}

export async function deleteAgent(token: string, userId: string): Promise<void> {
  await expectOk(
    await authFetch(`/api/v1/agents/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: authHeaders(token),
    })
  );
}
