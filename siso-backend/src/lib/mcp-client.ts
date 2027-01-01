/**
 * A small MCP client over Streamable HTTP (docs/agents.md, "Connected tools (MCP)"): it lists a
 * server's tools and calls them, nothing else. It speaks the stateless 2026-07-28 revision and
 * falls back to the older `initialize` handshake.
 *
 * The URL comes from a user and the server is not trusted: https only, no redirects (they could
 * carry the token elsewhere), and bounded time and response size.
 */

/** The stateless revision: no handshake, version and capabilities in every request. */
export const MCP_MODERN_VERSION = "2026-07-28";
/** Newest revision that starts with `initialize`; the server may answer with an older one. */
const MCP_LEGACY_VERSION = "2025-11-25";
const CLIENT_INFO = { name: "siso", version: "1.0.0" };

/** Budget for one connect or one tool call, every request in it included. */
const MCP_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_TOOL_PAGES = 5;
/** Tools kept from one server. */
export const MAX_LISTED_TOOLS = 60;
const MAX_TOOL_DESCRIPTION = 500;
/** Each allowed tool's schema is sent with every model call, so huge ones are left out. */
const MAX_TOOL_SCHEMA = 4000;
/** Characters of a tool result the model sees. */
const MAX_RESULT_TEXT = 8000;

/** -32020 header mismatch, -32021 missing capability, -32022 unsupported version. */
const MODERN_ERROR_CODES = new Set([-32020, -32021, -32022]);

/** A failure in words that are safe to show the owner. */
export class McpError extends Error {}

export type McpEndpoint = { url: string; token: string | null };

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server says it changes nothing. A hint only: the server is not trusted. */
  readOnly: boolean;
};

export type McpToolResult = { ok: boolean; text: string };

type JsonObject = Record<string, unknown>;
type RpcReply = { result?: JsonObject; error?: { code: number; data?: unknown } };
type HttpReply = { status: number; rpc: RpcReply | null; sessionId: string | null };

function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

/** The JSON-RPC response to request `id`, or null for anything else (e.g. a notification). */
function asReply(value: unknown, id: number): RpcReply | null {
  const message = asObject(value);
  if (!message) {
    return null;
  }
  const error = asObject(message.error);
  if (error) {
    // An error about a request the server could not read has no id.
    return message.id === id || message.id === null || message.id === undefined
      ? { error: { code: typeof error.code === "number" ? error.code : 0, data: error.data } }
      : null;
  }
  const result = asObject(message.result);
  return result && message.id === id ? { result } : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Reads a JSON or event-stream body up to the reply to `id`, then drops the connection. */
async function readReply(response: Response, id: number): Promise<RpcReply | null> {
  if (!response.body) {
    return null;
  }
  const isStream = (response.headers.get("Content-Type") ?? "").includes("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let buffer = "";
  let data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) {
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
          throw new McpError("The server sent too much data");
        }
      }
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (isStream) {
        // The end of the stream also ends the last event.
        const lines = (done ? `${buffer}\n\n` : buffer).split("\n");
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.replace(/\r$/, "");
          if (line.startsWith("data:")) {
            data.push(line.slice(5).replace(/^ /, ""));
          } else if (line === "" && data.length > 0) {
            const reply = asReply(parseJson(data.join("\n")), id);
            data = [];
            if (reply) {
              return reply;
            }
          }
        }
      }
      if (done) {
        return isStream ? null : asReply(parseJson(buffer), id);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Checks a URL the owner typed. Workers cannot reach private networks; this also keeps mistakes out. */
export function parseMcpUrl(
  value: unknown
): { ok: true; url: string; host: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(typeof value === "string" ? value.trim() : "");
  } catch {
    return { ok: false, error: "Enter the server's full URL, starting with https://" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "The server URL must start with https://" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "Put the access token in its own field, not in the URL" };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const isIp = host.startsWith("[") || /^[\d.]+$/.test(host);
  if (
    isIp ||
    !host.includes(".") ||
    /\.(localhost|local|internal|lan|home|arpa|test|invalid)$/.test(host) ||
    url.port !== ""
  ) {
    return { ok: false, error: "The server must have a public web address" };
  }
  url.hash = "";
  return { ok: true, url: url.href, host };
}

export class McpClient {
  private nextId = 1;
  private sessionId: string | null = null;
  private legacyReady = false;

  /** `protocol` is the version found when the server was connected, or null to find out. */
  constructor(
    private readonly endpoint: McpEndpoint,
    public protocol: string | null = null
  ) {}

  /** Connects, working out which protocol the server speaks, and returns its usable tools. */
  async listTools(): Promise<{ tools: McpTool[]; skipped: number }> {
    return this.withTimeout(async (signal) => {
      const tools = new Map<string, McpTool>();
      let skipped = 0;
      let cursor: string | undefined;
      let page = this.protocol ? await this.request("tools/list", {}, signal) : await this.probe(signal);
      for (let pages = 1; ; pages += 1) {
        for (const item of Array.isArray(page.tools) ? page.tools : []) {
          const tool = parseTool(item);
          if (tool && tools.size < MAX_LISTED_TOOLS) {
            tools.set(tool.name, tool);
          } else {
            skipped += 1;
          }
        }
        // An empty string is a valid cursor.
        cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
        if (cursor === undefined || pages >= MAX_TOOL_PAGES) {
          return { tools: [...tools.values()], skipped };
        }
        page = await this.request("tools/list", { cursor }, signal);
      }
    });
  }

  /** Never retried: the tool may already have done its work. */
  async callTool(name: string, args: JsonObject): Promise<McpToolResult> {
    return this.withTimeout(async (signal) => {
      const result = await this.request("tools/call", { name, arguments: args }, signal);
      if (result.resultType === "input_required") {
        throw new McpError("The tool needs extra input that is not supported here");
      }
      return { ok: result.isError !== true, text: resultText(result) };
    });
  }

  private async withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.timeout(MCP_TIMEOUT_MS);
    try {
      return await run(signal);
    } catch (error) {
      if (error instanceof McpError) {
        throw error;
      }
      throw new McpError(
        signal.aborted ? "The server took too long to answer" : "Could not reach the server"
      );
    }
  }

  /** The first request to a new server: try the current protocol, then the older handshake. */
  private async probe(signal: AbortSignal): Promise<JsonObject> {
    const reply = await this.send("tools/list", {}, MCP_MODERN_VERSION, signal);
    if (reply.rpc?.result) {
      this.protocol = MCP_MODERN_VERSION;
      return reply.rpc.result;
    }
    const error = reply.rpc?.error;
    if (error && MODERN_ERROR_CODES.has(error.code)) {
      const supported = asObject(error.data)?.supported;
      const hasLegacy =
        Array.isArray(supported) &&
        supported.some((version) => typeof version === "string" && version <= MCP_LEGACY_VERSION);
      if (!hasLegacy) {
        throw new McpError("The server uses an MCP version that is not supported here");
      }
    }
    await this.initialize(signal);
    return this.request("tools/list", {}, signal);
  }

  private async initialize(signal: AbortSignal): Promise<void> {
    const version =
      this.protocol && this.protocol !== MCP_MODERN_VERSION ? this.protocol : MCP_LEGACY_VERSION;
    const reply = await this.send(
      "initialize",
      { protocolVersion: version, capabilities: {}, clientInfo: CLIENT_INFO },
      null,
      signal
    );
    const negotiated = reply.rpc?.result?.protocolVersion;
    if (typeof negotiated !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(negotiated)) {
      throw new McpError("That address did not answer like an MCP server");
    }
    this.protocol = negotiated;
    this.sessionId = reply.sessionId;
    await this.send("notifications/initialized", null, negotiated, signal);
    this.legacyReady = true;
  }

  private async request(method: string, params: JsonObject, signal: AbortSignal): Promise<JsonObject> {
    if (this.protocol !== MCP_MODERN_VERSION && !this.legacyReady) {
      await this.initialize(signal);
    }
    const { rpc } = await this.send(method, params, this.protocol, signal);
    if (!rpc?.result) {
      throw new McpError(
        rpc?.error ? `The server refused the request (${rpc.error.code})` : "The server gave no valid answer"
      );
    }
    return rpc.result;
  }

  /** One POST. `params: null` sends a notification, which has no reply. */
  private async send(
    method: string,
    params: JsonObject | null,
    version: string | null,
    signal: AbortSignal
  ): Promise<HttpReply> {
    const id = this.nextId++;
    const isModern = version === MCP_MODERN_VERSION;
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    if (this.endpoint.token) {
      headers.Authorization = `Bearer ${this.endpoint.token}`;
    }
    if (version) {
      headers["MCP-Protocol-Version"] = version;
    }
    if (isModern) {
      headers["Mcp-Method"] = method;
      if (typeof params?.name === "string") {
        headers["Mcp-Name"] = params.name;
      }
    } else if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    const meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    const response = await fetch(this.endpoint.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(params ? { id } : {}),
        method,
        ...(params ? { params: isModern ? { ...params, _meta: meta } : params } : {}),
      }),
      redirect: "manual",
      signal,
    });

    const { status } = response;
    const problem =
      status === 401 || status === 403
        ? this.endpoint.token
          ? "The server did not accept the access token"
          : "The server needs an access token"
        : status >= 300 && status < 400
          ? "The server redirects to another address. Use its final URL"
          : status === 429
            ? "The server is busy. Try again shortly"
            : status >= 500
              ? "The server had a problem. Try again later"
              : null;
    if (problem || !params) {
      await response.body?.cancel().catch(() => undefined);
      if (problem) {
        throw new McpError(problem);
      }
      return { status, rpc: null, sessionId: null };
    }
    return {
      status,
      rpc: await readReply(response, id),
      sessionId: response.headers.get("Mcp-Session-Id"),
    };
  }
}

/** A tool we can offer to the model, or null when it is malformed, too big or needs more support. */
function parseTool(value: unknown): McpTool | null {
  const tool = asObject(value);
  const schema = asObject(tool?.inputSchema);
  // The name also goes into a header.
  if (!tool || !schema || typeof tool.name !== "string" || !/^[\x21-\x7e]{1,128}$/.test(tool.name)) {
    return null;
  }
  const { $schema: _schema, ...inputSchema } = schema;
  const size = JSON.stringify(inputSchema);
  // Parameters mirrored into headers (`x-mcp-header`) are not supported.
  if (size.length > MAX_TOOL_SCHEMA || size.includes('"x-mcp-header"')) {
    return null;
  }
  return {
    name: tool.name,
    description: (typeof tool.description === "string" ? tool.description : "")
      .trim()
      .slice(0, MAX_TOOL_DESCRIPTION),
    inputSchema: { ...inputSchema, type: "object" },
    readOnly: asObject(tool.annotations)?.readOnlyHint === true,
  };
}

/** The text of a tool result; images, audio and links are only named. */
function resultText(result: JsonObject): string {
  const parts = (Array.isArray(result.content) ? result.content : []).map((item) => {
    const block = asObject(item);
    if (typeof block?.text === "string") {
      return block.text;
    }
    const embedded = asObject(block?.resource)?.text;
    if (typeof embedded === "string") {
      return embedded;
    }
    return typeof block?.uri === "string" ? block.uri : `[${String(block?.type ?? "content")} left out]`;
  });
  const text =
    parts.join("\n").trim() ||
    (result.structuredContent === undefined ? "" : JSON.stringify(result.structuredContent));
  return text.length > MAX_RESULT_TEXT ? `${text.slice(0, MAX_RESULT_TEXT)}… (cut)` : text;
}
