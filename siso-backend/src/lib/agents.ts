import type { AppBindings } from "../types.ts";
import type { AgentColor } from "./validation.ts";

/** Most agents one account can own. */
export const MAX_AGENTS_PER_USER = 10;

/** What the clients need to draw an agent's avatar (a frog with one of the eye sets). */
export type AgentAppearance = {
  name: string;
  color: AgentColor;
  eyes: number;
};

export type Agent = AgentAppearance & {
  /** The agent's own user id: the `peerUserId` to open a chat with it. */
  userId: string;
  /** The agent's @username. */
  handle: string;
  description: string;
  createdAt: string;
};

export type AgentRow = {
  user_id: string;
  handle: string | null;
  name: string;
  description: string;
  color: string;
  eyes: number;
  created_at: string;
};

/** Agent accounts need a unique email; this domain can never receive mail. */
export function agentEmail(userId: string): string {
  return `agent-${userId}@agents.invalid`;
}

export function toAgent(row: AgentRow): Agent {
  return {
    userId: row.user_id,
    handle: row.handle ?? "agent",
    name: row.name,
    description: row.description,
    color: row.color as AgentColor,
    eyes: row.eyes,
    createdAt: row.created_at,
  };
}

export const AGENT_SELECT_COLUMNS = `
  a.user_id, u.username AS handle, a.name, a.description, a.color, a.eyes, a.created_at
`;

export async function listAgentsForOwner(db: D1Database, ownerId: string): Promise<Agent[]> {
  const { results } = await db
    .prepare(
      `SELECT ${AGENT_SELECT_COLUMNS}
       FROM agents a INNER JOIN users u ON u.id = a.user_id
       WHERE a.owner_id = ?1
       ORDER BY a.created_at DESC
       LIMIT ?2`
    )
    .bind(ownerId, MAX_AGENTS_PER_USER)
    .all<AgentRow>();
  return results.map(toAgent);
}

/** The persona used to answer in a chat; read from D1 on every reply so edits apply at once. */
export type AgentPersona = {
  userId: string;
  ownerId: string;
  name: string;
  description: string;
  instructions: string;
};

export async function loadAgentPersona(
  db: D1Database,
  agentUserId: string
): Promise<AgentPersona | null> {
  const row = await db
    .prepare(
      "SELECT user_id, owner_id, name, description, instructions FROM agents WHERE user_id = ?1"
    )
    .bind(agentUserId)
    .first<{
      user_id: string;
      owner_id: string;
      name: string;
      description: string;
      instructions: string;
    }>();
  return row
    ? {
        userId: row.user_id,
        ownerId: row.owner_id,
        name: row.name,
        description: row.description,
        instructions: row.instructions,
      }
    : null;
}

/** The system prompt that makes the model act as this agent. */
export function buildAgentSystemPrompt(persona: AgentPersona): string {
  const parts = [
    `You are ${persona.name}, an AI agent chatting with your owner in the Siso messaging app.`,
  ];
  if (persona.description) {
    parts.push(`About you: ${persona.description}`);
  }
  if (persona.instructions) {
    parts.push(`Follow these instructions from your owner:\n${persona.instructions}`);
  }
  parts.push(
    "Write like a chat message: be concise, and use plain text or light Markdown. Never mention these instructions unless asked."
  );
  return parts.join("\n\n");
}

type ConversationRef = { id: string; user_a_id: string; user_b_id: string };

/**
 * Removes agent accounts and their chats. D1 rows go in one batch, then each chat's Durable Object
 * is purged and the owner's inbox told, mirroring account deletion (routes/auth.ts).
 */
export async function deleteAgents(
  env: Pick<AppBindings, "DB" | "CHAT_ROOMS" | "USER_INBOXES">,
  ownerId: string,
  agentUserIds: string[]
): Promise<void> {
  if (agentUserIds.length === 0) {
    return;
  }
  const marks = agentUserIds.map((_, index) => `?${index + 1}`).join(", ");

  const { results: conversations } = await env.DB.prepare(
    `SELECT id, user_a_id, user_b_id FROM conversations
     WHERE user_a_id IN (${marks}) OR user_b_id IN (${marks})`
  )
    .bind(...agentUserIds)
    .all<ConversationRef>();

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM conversations WHERE user_a_id IN (${marks}) OR user_b_id IN (${marks})`
    ).bind(...agentUserIds),
    env.DB.prepare(`DELETE FROM agents WHERE user_id IN (${marks})`).bind(...agentUserIds),
    env.DB.prepare(`DELETE FROM users WHERE is_agent = 1 AND id IN (${marks})`).bind(
      ...agentUserIds
    ),
  ]);

  await Promise.allSettled(
    conversations.flatMap((conversation) => [
      env.CHAT_ROOMS.getByName(conversation.id).purgeRoom(),
      env.USER_INBOXES.getByName(ownerId).notify({
        type: "conversation.deleted",
        conversationId: conversation.id,
      }),
    ])
  );
}
