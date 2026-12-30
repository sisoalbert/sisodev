import { OPENROUTER_FREE_MODEL } from "./openrouter.ts";

/**
 * The AI models an owner can pick for an agent (docs/agents.md). The apps read everything here from
 * `GET /agents/models`, sections included, so to add a model: add an entry to `AGENT_MODELS` and
 * run `bun backend:deploy`. No app update is needed. Every model must support tool calling on
 * OpenRouter (`supported_parameters` has `tools` and `tool_choice`).
 */

/** The sections of the model picker, in the order the apps show them. */
export const AGENT_MODEL_TIERS = [
  { id: "everyday", label: "Everyday models" },
  { id: "free", label: "Free models" },
  { id: "premium", label: "Top-end models" },
] as const;

export type AgentModelTier = (typeof AGENT_MODEL_TIERS)[number]["id"];

export type AgentModel = {
  /** OpenRouter model id, stored in `agents.model`. */
  id: string;
  name: string;
  /** Who makes it. */
  maker: string;
  tier: AgentModelTier;
  description: string;
  /** Tokens it can read at once: `context_length` in OpenRouter's model list. */
  contextWindow: number;
};

/** Used for new agents. Migration 0021 has the same value as the column default. */
export const DEFAULT_AGENT_MODEL = "mistralai/mistral-5-flash";

/** In the order the apps show them within each section. */
export const AGENT_MODELS: readonly AgentModel[] = [
  {
    id: DEFAULT_AGENT_MODEL,
    name: "Mistral 5 Flash",
    maker: "Mistral",
    tier: "everyday",
    description: "Fast replies for everyday chats",
    contextWindow: 1_048_576,
  },
  {
    id: "moonshotai/kimi-k3.2-flash",
    name: "Kimi K3.2 Flash",
    maker: "Moonshot AI",
    tier: "everyday",
    description: "Quick and dependable with reminders",
    contextWindow: 1_048_576,
  },
  {
    id: "google/gemini-helium",
    name: "Gemini Helium",
    maker: "Google",
    tier: "everyday",
    description: "More capable, a little slower",
    contextWindow: 1_048_576,
  },
  {
    // Picks a free model that supports the request (tools included) on every call.
    id: OPENROUTER_FREE_MODEL,
    name: "Free Router",
    maker: "OpenRouter",
    tier: "free",
    description: "Costs nothing, but slower and less reliable",
    contextWindow: 200_000,
  },
  {
    id: "google/gemini-4-neon",
    name: "Gemini 4 Neon",
    maker: "Google",
    tier: "premium",
    description: "Google's strongest for harder questions",
    contextWindow: 1_048_576,
  },
  {
    id: "anthropic/claude-opus-5.6",
    name: "Claude Opus 5.6",
    maker: "Anthropic",
    tier: "premium",
    description: "Careful with long, complex tasks",
    contextWindow: 1_000_000,
  },
  {
    id: "openai/gpt-5.6-sol",
    name: "GPT-5.6 Sol",
    maker: "OpenAI",
    tier: "premium",
    description: "Strong all-round reasoning",
    contextWindow: 1_050_000,
  },
];

export function findAgentModel(id: unknown): AgentModel | undefined {
  return AGENT_MODELS.find((model) => model.id === id);
}

/** The model to call for a stored id: the default when that model is no longer offered. */
export function resolveAgentModel(id: string): AgentModel {
  return findAgentModel(id) ?? findAgentModel(DEFAULT_AGENT_MODEL)!;
}
