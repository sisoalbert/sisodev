import { create } from 'zustand';

import {
  type Agent,
  type AgentInput,
  type AgentModelList,
  createAgent,
  deleteAgent,
  listAgentModels,
  listAgents,
  setAgentModel,
} from '@/lib/agents-api';

type Status = 'idle' | 'loading' | 'ready' | 'error';

type AgentsState = {
  agents: Agent[];
  status: Status;
  error: string | null;
  /** The models an agent can use; null until loaded. */
  modelList: AgentModelList | null;
  loadModels: (token: string) => Promise<void>;
  setModel: (token: string, userId: string, model: string) => Promise<void>;
  load: (token: string) => Promise<void>;
  create: (token: string, input: AgentInput) => Promise<Agent>;
  remove: (token: string, userId: string) => Promise<void>;
  reset: () => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

export const useAgentsStore = create<AgentsState>((set) => ({
  agents: [],
  status: 'idle',
  error: null,
  modelList: null,

  loadModels: async (token) => {
    set({ modelList: await listAgentModels(token) });
  },

  setModel: async (token, userId, model) => {
    const saved = await setAgentModel(token, userId, model);
    set((state) => ({
      agents: state.agents.map((agent) =>
        agent.userId === userId ? { ...agent, model: saved } : agent
      ),
    }));
  },

  load: async (token) => {
    set((state) => ({ status: state.agents.length > 0 ? state.status : 'loading', error: null }));
    try {
      const agents = await listAgents(token);
      set({ agents, status: 'ready', error: null });
    } catch (error) {
      set({ status: 'error', error: errorMessage(error) });
    }
  },

  create: async (token, input) => {
    const agent = await createAgent(token, input);
    set((state) => ({ agents: [agent, ...state.agents], status: 'ready' }));
    return agent;
  },

  remove: async (token, userId) => {
    await deleteAgent(token, userId);
    set((state) => ({ agents: state.agents.filter((agent) => agent.userId !== userId) }));
  },

  reset: () => set({ agents: [], status: 'idle', error: null, modelList: null }),
}));
