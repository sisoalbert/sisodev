/**
 * MCP servers linked to one AI agent (docs/agents.md, "Connected tools (MCP)"). The owner adds
 * them in the app; the agent only ever gets the tools its owner allowed, never the URL or token.
 */
import { importSealKey, openText, sealText } from "./crypto.ts";
import { McpClient, type McpEndpoint, McpError, type McpTool, parseMcpUrl } from "./mcp-client.ts";
import type { AgentToolSpec } from "./openrouter.ts";

export const MAX_MCP_SERVERS_PER_AGENT = 3;
/** Every allowed tool is sent with every model call, so each one makes all replies cost more. */
export const MAX_ENABLED_MCP_TOOLS = 10;
const MAX_MCP_NAME_LENGTH = 40;
const MAX_MCP_TOKEN_LENGTH = 4096;
const MAX_MCP_URL_LENGTH = 2048;
/** Usage counters keep 60 characters of `tool:<name>` (lib/agent-trace.ts). */
const MAX_TOOL_ALIAS = 55;
/** Starts every MCP tool name the model sees, so none can pose as a built-in tool. */
export const MCP_TOOL_PREFIX = "mcp_";

type StoredTool = McpTool & { enabled: boolean };

type McpServerRow = {
  id: string;
  agent_user_id: string;
  name: string;
  host: string;
  config_enc: string;
  protocol: string;
  tools_json: string;
  enabled: number;
  created_at: string;
};

const COLUMNS =
  "id, agent_user_id, name, host, config_enc, protocol, tools_json, enabled, created_at";

/** What the owner sees. The URL and token never leave the server again. */
export type AgentMcpServer = {
  id: string;
  name: string;
  host: string;
  enabled: boolean;
  tools: { name: string; description: string; readOnly: boolean; enabled: boolean }[];
  createdAt: string;
};

type Failure = { ok: false; status: 400 | 404 | 409 | 502 | 503; error: string };
type ServerResult = { ok: true; server: AgentMcpServer; skippedTools: number } | Failure;

const NOT_FOUND: Failure = { ok: false, status: 404, error: "Connection not found" };
const NOT_CONFIGURED: Failure = {
  ok: false,
  status: 503,
  error: "Connected tools are not set up on this server",
};

/** `MCP_ENCRYPTION_KEY` is an optional secret, so it is not in the generated Env type. */
export function mcpKey(env: unknown): string | undefined {
  return (env as { MCP_ENCRYPTION_KEY?: string }).MCP_ENCRYPTION_KEY;
}

function parseTools(json: string): StoredTool[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as StoredTool[]) : [];
  } catch {
    return [];
  }
}

/** Parts of a host that say nothing about whose server it is. */
const GENERIC_HOST_PARTS = new Set(["mcp", "api", "www", "app", "server", "remote"]);

/** The name the owner gave it. Without one the host was stored: "mcp.deepwiki.com" is "Deepwiki". */
function displayName({ name, host }: Pick<McpServerRow, "name" | "host">): string {
  if (name !== host.slice(0, MAX_MCP_NAME_LENGTH)) {
    return name;
  }
  const part = host.split(".").slice(0, -1).find((item) => !GENERIC_HOST_PARTS.has(item));
  return part ? part[0].toUpperCase() + part.slice(1) : name;
}

/** "Read wiki structure · Deepwiki" for each tool name the model sees, as the owner should read it. */
export async function loadMcpToolLabels(
  db: D1Database,
  agentUserId: string
): Promise<Map<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_mcp_servers WHERE agent_user_id = ?1 ORDER BY created_at, id`
    )
    .bind(agentUserId)
    .all<McpServerRow>();
  const labels = new Map<string, string>();
  for (const row of results) {
    for (const { name } of parseTools(row.tools_json)) {
      const words = name.replace(/[^A-Za-z0-9]+/g, " ").trim() || name;
      labels.set(
        toolAlias(row.name, name, labels),
        `${words[0].toUpperCase()}${words.slice(1)} · ${displayName(row)}`
      );
    }
  }
  return labels;
}

function toServer(row: McpServerRow): AgentMcpServer {
  return {
    id: row.id,
    name: displayName(row),
    host: row.host,
    enabled: row.enabled === 1,
    tools: parseTools(row.tools_json).map(({ name, description, readOnly, enabled }) => ({
      name,
      description,
      readOnly,
      enabled,
    })),
    createdAt: row.created_at,
  };
}

/** Binds a sealed config to its row and agent. */
function sealContext(id: string, agentUserId: string): string {
  return `agent-mcp:${id}:${agentUserId}`;
}

async function openEndpoint(key: CryptoKey, row: McpServerRow): Promise<McpEndpoint | null> {
  const text = await openText(key, row.config_enc, sealContext(row.id, row.agent_user_id));
  return text === null ? null : (JSON.parse(text) as McpEndpoint);
}

/**
 * Which tools start allowed: only ones that say they change nothing. The owner turns on the rest.
 * After a refresh the owner's choices stay, except for a tool that stopped being read-only.
 */
function chooseTools(tools: McpTool[], previous: StoredTool[] = []): StoredTool[] {
  const before = new Map(previous.map((tool) => [tool.name, tool]));
  let left = MAX_ENABLED_MCP_TOOLS;
  return tools.map((tool) => {
    const old = before.get(tool.name);
    const wanted = old
      ? old.enabled && (tool.readOnly || !old.readOnly)
      : // On a refresh, new tools wait for the owner.
        previous.length === 0 && tool.readOnly;
    const enabled = wanted && left > 0;
    if (enabled) {
      left -= 1;
    }
    return { ...tool, enabled };
  });
}

export type McpServerInput = { name: string; host: string; endpoint: McpEndpoint };

export function validateMcpServerInput(
  body: unknown
): ({ ok: true } & McpServerInput) | { ok: false; error: string } {
  const record = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof record.url === "string" && record.url.length > MAX_MCP_URL_LENGTH) {
    return { ok: false, error: "The server URL is too long" };
  }
  const url = parseMcpUrl(record.url);
  if (!url.ok) {
    return url;
  }
  const rawName = typeof record.name === "string" ? record.name : "";
  const name = rawName.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() || url.host;
  const rawToken = record.token ?? "";
  if (typeof rawToken !== "string") {
    return { ok: false, error: "The access token must be text" };
  }
  // People paste the whole header value.
  const token = rawToken.trim().replace(/^Bearer\s+/i, "");
  if (token.length > MAX_MCP_TOKEN_LENGTH || !/^[\x21-\x7e]*$/.test(token)) {
    return { ok: false, error: "That does not look like an access token" };
  }
  return {
    ok: true,
    name: name.slice(0, MAX_MCP_NAME_LENGTH),
    host: url.host,
    endpoint: { url: url.url, token: token || null },
  };
}

export async function listAgentMcpServers(
  db: D1Database,
  ownerId: string,
  agentUserId: string
): Promise<AgentMcpServer[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_mcp_servers
        WHERE agent_user_id = ?1 AND owner_id = ?2 ORDER BY created_at, id`
    )
    .bind(agentUserId, ownerId)
    .all<McpServerRow>();
  return results.map(toServer);
}

/** Connects to the server first, so only one that works is ever saved. The caller checks the owner. */
export async function addAgentMcpServer(
  db: D1Database,
  rawKey: string | undefined,
  ownerId: string,
  agentUserId: string,
  input: McpServerInput
): Promise<ServerResult> {
  const key = await importSealKey(rawKey);
  if (!key) {
    return NOT_CONFIGURED;
  }
  const full: Failure = {
    ok: false,
    status: 409,
    error: `An agent can have at most ${MAX_MCP_SERVERS_PER_AGENT} connections`,
  };
  if ((await listAgentMcpServers(db, ownerId, agentUserId)).length >= MAX_MCP_SERVERS_PER_AGENT) {
    return full;
  }

  const client = new McpClient(input.endpoint);
  let listed: Awaited<ReturnType<McpClient["listTools"]>>;
  try {
    listed = await client.listTools();
  } catch (error) {
    return connectFailure(error);
  }
  if (listed.tools.length === 0) {
    return { ok: false, status: 502, error: "The server has no tools your agent can use" };
  }

  const id = crypto.randomUUID();
  const sealed = await sealText(key, JSON.stringify(input.endpoint), sealContext(id, agentUserId));
  // Counted again in the insert: two requests can connect at the same time.
  const row = await db
    .prepare(
      `INSERT INTO agent_mcp_servers
         (id, owner_id, agent_user_id, name, host, config_enc, protocol, tools_json, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9
        WHERE (SELECT COUNT(*) FROM agent_mcp_servers WHERE agent_user_id = ?3) < ?10
       RETURNING ${COLUMNS}`
    )
    .bind(
      id,
      ownerId,
      agentUserId,
      input.name,
      input.host,
      sealed,
      client.protocol,
      JSON.stringify(chooseTools(listed.tools)),
      new Date().toISOString(),
      MAX_MCP_SERVERS_PER_AGENT
    )
    .first<McpServerRow>();
  return row ? { ok: true, server: toServer(row), skippedTools: listed.skipped } : full;
}

function connectFailure(error: unknown): Failure {
  if (error instanceof McpError) {
    return { ok: false, status: 502, error: error.message };
  }
  throw error;
}

function findRow(
  db: D1Database,
  ownerId: string,
  agentUserId: string,
  id: string
): Promise<McpServerRow | null> {
  return db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_mcp_servers
        WHERE id = ?1 AND agent_user_id = ?2 AND owner_id = ?3`
    )
    .bind(id, agentUserId, ownerId)
    .first<McpServerRow>();
}

/** Turns the connection or single tools on and off. `enabledTools` is the whole new list. */
export async function updateAgentMcpServer(
  db: D1Database,
  ownerId: string,
  agentUserId: string,
  id: string,
  body: unknown
): Promise<ServerResult> {
  const change = (typeof body === "object" && body !== null ? body : {}) as {
    enabled?: unknown;
    enabledTools?: unknown;
  };
  const { enabled, enabledTools } = change;
  if (
    (enabled !== undefined && typeof enabled !== "boolean") ||
    (enabledTools !== undefined && !Array.isArray(enabledTools)) ||
    (enabled === undefined && enabledTools === undefined)
  ) {
    return { ok: false, status: 400, error: "Send enabled or enabledTools" };
  }
  const row = await findRow(db, ownerId, agentUserId, id);
  if (!row) {
    return NOT_FOUND;
  }
  let tools = parseTools(row.tools_json);
  if (Array.isArray(enabledTools)) {
    const wanted = new Set<unknown>(enabledTools);
    tools = tools.map((tool) => ({ ...tool, enabled: wanted.has(tool.name) }));
    if (tools.filter((tool) => tool.enabled).length > MAX_ENABLED_MCP_TOOLS) {
      return {
        ok: false,
        status: 400,
        error: `Allow at most ${MAX_ENABLED_MCP_TOOLS} tools per connection`,
      };
    }
  }
  const updated = await db
    .prepare(
      `UPDATE agent_mcp_servers SET enabled = ?2, tools_json = ?3, updated_at = ?4
        WHERE id = ?1 RETURNING ${COLUMNS}`
    )
    .bind(
      id,
      enabled === undefined ? row.enabled : enabled ? 1 : 0,
      JSON.stringify(tools),
      new Date().toISOString()
    )
    .first<McpServerRow>();
  return updated ? { ok: true, server: toServer(updated), skippedTools: 0 } : NOT_FOUND;
}

/** Reads the server's tool list again. */
export async function refreshAgentMcpServer(
  db: D1Database,
  rawKey: string | undefined,
  ownerId: string,
  agentUserId: string,
  id: string
): Promise<ServerResult> {
  const key = await importSealKey(rawKey);
  if (!key) {
    return NOT_CONFIGURED;
  }
  const row = await findRow(db, ownerId, agentUserId, id);
  if (!row) {
    return NOT_FOUND;
  }
  const endpoint = await openEndpoint(key, row);
  if (!endpoint) {
    return { ok: false, status: 409, error: "The saved token can't be read. Remove and add it again" };
  }
  // No known protocol: the server may have been upgraded since.
  const client = new McpClient(endpoint);
  let listed: Awaited<ReturnType<McpClient["listTools"]>>;
  try {
    listed = await client.listTools();
  } catch (error) {
    return connectFailure(error);
  }
  const updated = await db
    .prepare(
      `UPDATE agent_mcp_servers SET protocol = ?2, tools_json = ?3, updated_at = ?4
        WHERE id = ?1 RETURNING ${COLUMNS}`
    )
    .bind(
      id,
      client.protocol,
      JSON.stringify(chooseTools(listed.tools, parseTools(row.tools_json))),
      new Date().toISOString()
    )
    .first<McpServerRow>();
  return updated
    ? { ok: true, server: toServer(updated), skippedTools: listed.skipped }
    : NOT_FOUND;
}

export async function deleteAgentMcpServer(
  db: D1Database,
  ownerId: string,
  agentUserId: string,
  id: string
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM agent_mcp_servers WHERE id = ?1 AND agent_user_id = ?2 AND owner_id = ?3")
    .bind(id, agentUserId, ownerId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export type McpCallResult =
  | { ok: true; message: string; result: string }
  | { ok: false; error: string; details?: string };

/** The MCP tools of one reply. */
export type AgentMcpToolset = {
  specs: AgentToolSpec[];
  /** Names of the connected servers, for the prompt. */
  serverNames: string[];
  has(name: string): boolean;
  isReadOnly(name: string): boolean;
  call(name: string, args: Record<string, unknown>): Promise<McpCallResult>;
};

/** `mcp_<server>_<tool>` in the characters every model provider accepts, unique within the reply. */
function toolAlias(server: string, tool: string, taken: { has(name: string): boolean }): string {
  const clean = (text: string) => text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const base = `${MCP_TOOL_PREFIX}${clean(server).slice(0, 15).toLowerCase()}_${clean(tool)}`;
  let alias = base.slice(0, MAX_TOOL_ALIAS);
  for (let n = 2; taken.has(alias); n += 1) {
    alias = `${base.slice(0, MAX_TOOL_ALIAS - 3)}_${n}`;
  }
  return alias;
}

/**
 * Loads the tools the owner allowed for this agent, or null when there are none. Uses the saved
 * tool lists, so a server is only contacted when the agent really calls one of its tools.
 */
export async function loadAgentMcpTools(
  db: D1Database,
  rawKey: string | undefined,
  agentUserId: string
): Promise<AgentMcpToolset | null> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_mcp_servers
        WHERE agent_user_id = ?1 AND enabled = 1 ORDER BY created_at, id`
    )
    .bind(agentUserId)
    .all<McpServerRow>();
  if (results.length === 0) {
    return null;
  }
  const key = await importSealKey(rawKey);
  if (!key) {
    console.error(JSON.stringify({ event: "agent_mcp_not_configured" }));
    return null;
  }

  const tools = new Map<string, { row: McpServerRow; tool: StoredTool }>();
  const serverNames: string[] = [];
  for (const row of results) {
    const allowed = parseTools(row.tools_json).filter((tool) => tool.enabled);
    if (allowed.length > 0) {
      serverNames.push(displayName(row));
    }
    for (const tool of allowed) {
      tools.set(toolAlias(row.name, tool.name, tools), { row, tool });
    }
  }
  if (tools.size === 0) {
    return null;
  }

  /** One client per server and reply, so the older handshake runs at most once. */
  const clients = new Map<string, McpClient>();
  return {
    serverNames,
    specs: [...tools].map(([alias, { row, tool }]) => ({
      type: "function",
      function: {
        name: alias,
        description: `[${displayName(row)}] ${tool.description || tool.name}`,
        parameters: tool.inputSchema,
      },
    })),
    has: (name) => tools.has(name),
    isReadOnly: (name) => tools.get(name)?.tool.readOnly === true,
    async call(name, args) {
      const entry = tools.get(name);
      if (!entry) {
        return { ok: false, error: `Unknown tool: ${name}` };
      }
      const { row, tool } = entry;
      const serverName = displayName(row);
      let client = clients.get(row.id);
      if (!client) {
        const endpoint = await openEndpoint(key, row);
        if (!endpoint) {
          return { ok: false, error: `The connection to ${serverName} has to be added again.` };
        }
        client = new McpClient(endpoint, row.protocol);
        clients.set(row.id, client);
      }
      try {
        const result = await client.callTool(tool.name, args);
        return result.ok
          ? { ok: true, message: `Used ${tool.name} on ${serverName}.`, result: result.text }
          : { ok: false, error: `${tool.name} on ${serverName} failed.`, details: result.text };
      } catch (error) {
        if (error instanceof McpError) {
          return { ok: false, error: `${serverName}: ${error.message}.` };
        }
        throw error;
      }
    },
  };
}
