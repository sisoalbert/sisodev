/**
 * The AI models an owner can pick for an agent (docs/agents.md). The apps read this list from
 * `GET /agents/models`, so changing it needs a backend deploy but no app update. Every model must
 * support tool calling on OpenRouter.
 */
export type AgentModelTier = "everyday" | "premium";

export type AgentModel = {
  /** OpenRouter model id, stored in `agents.model`. */
  id: string;
  name: string;
  /** Who makes it. */
  maker: string;
  tier: AgentModelTier;
  description: string;
};

/** Used for new agents. Migration 0021 has the same value as the column default. */
export const DEFAULT_AGENT_MODEL = "mistralai/mistral-5-flash";

/** In the order the apps show them: low-cost models first, then the top-end ones. */
export const AGENT_MODELS: readonly AgentModel[] = [
  {
    id: DEFAULT_AGENT_MODEL,
    name: "Mistral 5 Flash",
    maker: "Mistral",
    tier: "everyday",
    description: "Fast replies for everyday chats",
  },
  {
    id: "moonshotai/kimi-k3.2-flash",
    name: "Kimi K3.2 Flash",
    maker: "Moonshot AI",
    tier: "everyday",
    description: "Quick and dependable with reminders",
  },
  {
    id: "google/gemini-helium",
    name: "Gemini Helium",
    maker: "Google",
    tier: "everyday",
    description: "More capable, a little slower",
  },
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    maker: "Google",
    tier: "premium",
    description: "Google's strongest for harder questions",
  },
  {
    id: "anthropic/claude-opus-5.6",
    name: "Claude Opus 5.6",
    maker: "Anthropic",
    tier: "premium",
    description: "Careful with long, complex tasks",
  },
  {
    id: "openai/gpt-5.6-sol",
    name: "GPT-5.6 Sol",
    maker: "OpenAI",
    tier: "premium",
    description: "Strong all-round reasoning",
  },
];

export function findAgentModel(id: unknown): AgentModel | undefined {
  return AGENT_MODELS.find((model) => model.id === id);
}

/** The model to call for a stored id: the default when that model is no longer offered. */
export function resolveAgentModel(id: string): AgentModel {
  return findAgentModel(id) ?? findAgentModel(DEFAULT_AGENT_MODEL)!;
}
