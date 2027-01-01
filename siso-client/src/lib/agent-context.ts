import type { AgentDetails } from '@/lib/agents-api';

/**
 * What fills an agent's context window on its next reply (docs/agents.md). It is worked out on the
 * device from data the app already has, so token counts are estimates. Things the backend does not
 * have yet are `unsupported`: swap in a real value here when they exist.
 */

/** Tokens or a count; `unsupported` when Siso has no such feature, `unknown` when not loaded. */
export type ContextValue = number | 'unsupported' | 'unknown';

export type ContextRow = {
  key: string;
  label: string;
  value: ContextValue;
  /** Swatch and bar color; null draws free space in the theme's own gray. */
  color: string | null;
};

export type AgentContext = {
  used: ContextValue;
  window: ContextValue;
  /** Parts of the window, in bar order. */
  rows: ContextRow[];
  /** Tools a model could load on demand. They take no space in the window. */
  deferred: ContextRow[];
  counts: Omit<ContextRow, 'color'>[];
  autoCompactAt: ContextValue;
  untilAutoCompact: ContextValue;
  lastCompacted: ContextValue;
};

export type ContextMessage = { senderId: string; text: string };

const COLORS = {
  blue: '#3B7DDD',
  orange: '#E8783E',
  green: '#4DB391',
  gray: '#858585',
  violet: '#6B4BDB',
  lightGray: '#BFBFBF',
} as const;

const CHARS_PER_TOKEN = 4;
/** Measured from `buildAgentSystemPrompt` with an empty persona, memory, reminder and note list. */
const BASE_PROMPT_CHARS = 4430;
/** Measured from `AGENT_TOOLS` as JSON, divided by its 12 tools. */
const CHARS_PER_TOOL = 595;
/** A rough average: MCP tools range from a few words to the server's 4,500-character cap. */
const CHARS_PER_MCP_TOOL = 800;
/** One line of the prompt's reminder list: id, title and time. At most 10 are sent. */
const CHARS_PER_REMINDER = 110;
const MAX_PROMPT_REMINDERS = 10;
/** One line of the prompt's note list: id, title and time. All of the agent's notes are listed. */
const CHARS_PER_NOTE = 102;
/** The `[Sent …]` stamp on each of the owner's messages. */
const CHARS_PER_STAMP = 35;

function toTokens(chars: number): number {
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

/** `messages` are the chat's sent messages, newest first; null while they are not loaded. */
export function buildAgentContext(
  { agent, environment, capabilities, mcpServers, scheduledReminders, noteCount = 0 }: AgentDetails,
  messages: ContextMessage[] | null
): AgentContext {
  const messageTokens = messages
    ? toTokens(
        messages
          .slice(0, environment.historyMessages)
          .reduce(
            (chars, { senderId, text }) =>
              chars + text.length + (senderId === agent.userId ? 0 : CHARS_PER_STAMP),
            0
          )
      )
    : null;
  const toolTokens = toTokens(capabilities.length * CHARS_PER_TOOL);
  // Older servers do not send the list.
  const mcpToolCount = mcpServers?.reduce(
    (count, server) => count + (server.enabled ? server.enabledTools : 0),
    0
  );
  const mcpTokens = toTokens((mcpToolCount ?? 0) * CHARS_PER_MCP_TOOL);
  const promptTokens = toTokens(
    BASE_PROMPT_CHARS +
      agent.name.length +
      agent.description.length +
      agent.instructions.length +
      Math.min(scheduledReminders, MAX_PROMPT_REMINDERS) * CHARS_PER_REMINDER +
      noteCount * CHARS_PER_NOTE
  );
  const memory = agent.memory.trim();
  const memoryTokens = toTokens(memory.length);

  const used =
    messageTokens === null
      ? 'unknown'
      : messageTokens + mcpTokens + toolTokens + promptTokens + memoryTokens;
  const window = environment.contextWindow ?? 'unknown';
  const free =
    typeof used === 'number' && typeof window === 'number' ? Math.max(0, window - used) : 'unknown';

  return {
    used,
    window,
    rows: [
      { key: 'messages', label: 'Messages', value: messageTokens ?? 'unknown', color: COLORS.blue },
      {
        key: 'mcp-tools',
        label: 'MCP tools',
        value: mcpToolCount === undefined ? 'unsupported' : mcpTokens,
        color: COLORS.orange,
      },
      { key: 'system-tools', label: 'System tools', value: toolTokens, color: COLORS.green },
      { key: 'system-prompt', label: 'System prompt', value: promptTokens, color: COLORS.gray },
      { key: 'skills', label: 'Skills', value: 'unsupported', color: COLORS.gray },
      {
        key: 'mcp-instructions',
        label: 'MCP server instructions',
        value: 'unsupported',
        color: COLORS.gray,
      },
      { key: 'memory', label: 'Memory files', value: memoryTokens, color: COLORS.gray },
      { key: 'added', label: 'Added since update', value: 'unsupported', color: COLORS.violet },
      {
        key: 'compact-buffer',
        label: 'Autocompact buffer',
        value: 'unsupported',
        color: COLORS.lightGray,
      },
      { key: 'free', label: 'Free space', value: free, color: null },
    ],
    deferred: [
      {
        key: 'mcp-deferred',
        label: 'MCP tools (deferred)',
        value: 'unsupported',
        color: COLORS.lightGray,
      },
      {
        key: 'system-deferred',
        label: 'System tools (deferred)',
        value: 'unsupported',
        color: COLORS.lightGray,
      },
    ],
    counts: [
      { key: 'mcp-count', label: 'MCP tools', value: mcpToolCount ?? 'unsupported' },
      { key: 'system-count', label: 'System tools', value: capabilities.length },
      { key: 'memory-count', label: 'Memory files', value: memory ? 1 : 0 },
      { key: 'skills-count', label: 'Skills', value: 'unsupported' },
      { key: 'mcp-deferred-count', label: 'MCP tools (deferred)', value: 'unsupported' },
    ],
    autoCompactAt: 'unsupported',
    untilAutoCompact: 'unsupported',
    lastCompacted: 'unsupported',
  };
}

/** `950`, `1.2K`, `157K`, `1.05M`. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  // From 999,500 the K form would round up to "1000K".
  if (tokens < 999_500) {
    const thousands = tokens / 1000;
    return `${thousands < 100 ? Number(thousands.toFixed(1)) : Math.round(thousands)}K`;
  }
  return `${Number((tokens / 1_000_000).toFixed(2))}M`;
}

/** Share of the window, or null when either side is not a number. */
export function formatShare(value: ContextValue, window: ContextValue): string | null {
  if (typeof value !== 'number' || typeof window !== 'number') return null;
  const percent = (value / window) * 100;
  if (percent > 0 && percent < 0.1) return '<0.1%';
  // Nearly all free is not all free.
  if (percent < 100 && percent > 99.9) return '>99.9%';
  return `${percent.toFixed(1)}%`;
}
