import type { ConversationSummary } from '@/lib/chat-api';

export type AgentStatus = 'running' | 'idle';

/**
 * A reply makes at most 3 model calls (5 with connected MCP tools) of up to 60 seconds each (siso-backend/src/lib/agent-tools.ts),
 * after up to 45 seconds to transcribe a voice message,
 * so an unanswered message older than this failed and is not being worked on.
 */
const MAX_REPLY_MS = 365_000;

/**
 * Whether the agent is writing a reply. The backend starts one for every message you send and always
 * ends it with a message from the agent, so it is running while the newest message is still yours.
 */
export function agentStatus(conversation: ConversationSummary | undefined, now: number): AgentStatus {
  const last = conversation?.lastMessage;
  if (!conversation || !last || last.senderId === conversation.peer.id) return 'idle';
  return now - Date.parse(last.createdAt) < MAX_REPLY_MS ? 'running' : 'idle';
}
