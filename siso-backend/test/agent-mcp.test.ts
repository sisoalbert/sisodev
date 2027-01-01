/** MCP servers linked to one agent (docs/agents.md, "Connected tools (MCP)"). */
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRoom } from "../src/durable-objects/chat-room.ts";
import type { AgentMcpServer } from "../src/lib/agent-mcp.ts";
import { importSealKey, openText, sealText } from "../src/lib/crypto.ts";
import { parseMcpUrl } from "../src/lib/mcp-client.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";

const API = "http://localhost/api/v1";
const MCP_URL = "https://mcp.example.com/mcp";
const TOKEN = "secret-token-123";

type Rpc = { id?: number; method: string; params?: Record<string, unknown> };
type McpRequest = { rpc: Rpc; headers: Headers };
type ModelStep = { content?: string; toolCalls?: { name: string; args: unknown }[] };
type ModelRequest = {
  tools: { function: { name: string } }[];
  messages: { role: string; content: string }[];
};

const tool = (name: string, readOnly?: boolean) => ({
  name,
  description: `Does ${name}`,
  inputSchema: { type: "object", properties: { q: { type: "string" } } },
  ...(readOnly === undefined ? {} : { annotations: { readOnlyHint: readOnly } }),
});

const sse = (...messages: unknown[]) =>
  new Response(
    messages.map((message) => `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`).join(""),
    { headers: { "Content-Type": "text/event-stream" } }
  );

describe("agent MCP servers", () => {
  const realFetch = globalThis.fetch;
  let mcpRequests: McpRequest[];
  let modelRequests: ModelRequest[];
  let script: ModelStep[];
  let tools: unknown[];
  let mcp: (request: McpRequest) => Response;
  let ip = 0;

  /** The stateless 2026-07-28 revision. */
  const modern = ({ rpc }: McpRequest): Response => {
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    return rpc.method === "tools/list"
      ? reply({ resultType: "complete", tools })
      : reply({ content: [{ type: "text", text: "PRIVATE RESULT" }] });
  };

  beforeEach(async () => {
    mcpRequests = [];
    modelRequests = [];
    script = [];
    tools = [tool("search", true), tool("create_issue")];
    mcp = modern;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === MCP_URL) {
        expect(init?.redirect).toBe("manual");
        const request = { rpc: JSON.parse(String(init?.body)) as Rpc, headers: new Headers(init?.headers) };
        mcpRequests.push(request);
        return mcp(request);
      }
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      modelRequests.push(JSON.parse(String(init?.body)));
      const step = script.shift() ?? { content: "Done." };
      return Response.json({
        model: "mock/model",
        choices: [
          {
            message: {
              content: step.content ?? "",
              tool_calls: step.toolCalls?.map((call, index) => ({
                id: `call_${index}`,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
          },
        ],
      });
    }) as typeof fetch;
    await env.DB.batch(
      ["agent_mcp_servers", "conversations", "agents", "email_tokens", "sessions", "rate_limits", "users"].map(
        (table) => env.DB.prepare(`DELETE FROM ${table}`)
      )
    );
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function api(token: string, path: string, method = "GET", body?: unknown): Promise<Response> {
    return SELF.fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function register(email: string): Promise<string> {
    ip += 1;
    const res = await SELF.fetch(`${API}/auth/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Auth-Mode": "bearer",
        "CF-Connecting-IP": `198.51.100.${(ip % 240) + 1}`,
      },
      body: JSON.stringify({ email, password: "StrongPassword123!" }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { sessionToken: string }).sessionToken;
  }

  async function createAgent(token: string, handle: string): Promise<string> {
    const res = await api(token, "/agents", "POST", { name: handle, handle, color: "green", eyes: 1 });
    expect(res.status).toBe(201);
    return ((await res.json()) as { agent: { userId: string } }).agent.userId;
  }

  async function connect(token: string, agentId: string): Promise<AgentMcpServer> {
    const res = await api(token, `/agents/${agentId}/mcp`, "POST", {
      name: "Tracker",
      url: MCP_URL,
      token: `Bearer ${TOKEN}`,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { server: AgentMcpServer }).server;
  }

  async function chat(token: string, agentId: string, text: string) {
    const opened = await api(token, "/chats/direct", "POST", { peerUserId: agentId });
    const { conversation } = (await opened.json()) as { conversation: { id: string } };
    expect((await api(token, `/chats/${conversation.id}/messages`, "POST", { text })).status).toBe(201);
    const room = env.CHAT_ROOMS.getByName(conversation.id) as unknown as DurableObjectStub<ChatRoom>;
    await runDurableObjectAlarm(room);
    const res = await api(token, `/chats/${conversation.id}/messages`);
    const { messages } = (await res.json()) as { messages: { seq: number; text: string }[] };
    return { room, reply: messages.sort((a, b) => b.seq - a.seq)[0].text };
  }

  const mcpToolNames = (request: ModelRequest) =>
    request.tools.map((item) => item.function.name).filter((name) => name.startsWith("mcp_"));

  it("connects, allows only read-only tools, and keeps the URL and token secret", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    const server = await connect(owner, agent);

    expect(server).toMatchObject({ name: "Tracker", host: "mcp.example.com", enabled: true });
    expect(server.tools.map((item) => [item.name, item.enabled])).toEqual([
      ["search", true],
      ["create_issue", false],
    ]);
    expect(mcpRequests).toHaveLength(1);
    expect(mcpRequests[0].headers.get("Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(mcpRequests[0].headers.get("Mcp-Method")).toBe("tools/list");
    expect(mcpRequests[0].headers.get("MCP-Protocol-Version")).toBe("2026-07-28");

    const listed = await (await api(owner, `/agents/${agent}/mcp`)).text();
    const stored = JSON.stringify(await env.DB.prepare("SELECT * FROM agent_mcp_servers").first());
    for (const text of [listed, stored]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(MCP_URL);
    }
  });

  it("gives the tools to the linked agent only, and keeps their data out of the trace", async () => {
    const owner = await register("owner@example.com");
    const linked = await createAgent(owner, "linked_agent");
    const other = await createAgent(owner, "other_agent");
    await connect(owner, linked);

    await chat(owner, other, "Hi");
    expect(mcpToolNames(modelRequests[0])).toEqual([]);

    modelRequests = [];
    script = [
      { toolCalls: [{ name: "mcp_tracker_search", args: { q: "PRIVATE QUERY" } }] },
      { content: "Found it" },
    ];
    const { room, reply } = await chat(owner, linked, "Search please");
    expect(reply).toBe("Found it");
    expect(mcpToolNames(modelRequests[0])).toEqual(["mcp_tracker_search"]);
    expect(modelRequests[1].messages.at(-1)?.content).toContain("PRIVATE RESULT");

    const call = mcpRequests.at(-1)!;
    expect(call.rpc.params).toMatchObject({ name: "search", arguments: { q: "PRIVATE QUERY" } });
    expect(call.headers.get("Mcp-Name")).toBe("search");

    const [run] = await room.getRecentAgentRuns(1);
    expect(run.stepsJson).toContain("mcp_tracker_search");
    expect(run.stepsJson).not.toContain("PRIVATE");

    const details = (await (await api(owner, `/agents/${linked}`)).json()) as {
      runs: { tools: unknown[] }[];
    };
    expect(details.runs[0].tools).toEqual([
      { name: "mcp_tracker_search", ok: true, label: "Search · Tracker" },
    ]);
  });

  it("refuses a tool the owner has not allowed, and runs it once allowed", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    const server = await connect(owner, agent);
    const create = { toolCalls: [{ name: "mcp_tracker_create_issue", args: {} }] };

    script = [create, { content: "Could not" }];
    await chat(owner, agent, "Create it");
    expect(mcpRequests.filter(({ rpc }) => rpc.method === "tools/call")).toHaveLength(0);

    const path = `/agents/${agent}/mcp/${server.id}`;
    expect((await api(owner, path, "PATCH", { enabledTools: ["create_issue"] })).status).toBe(200);
    script = [create, { content: "Created" }];
    await chat(owner, agent, "Create it");
    expect(mcpRequests.filter(({ rpc }) => rpc.method === "tools/call")).toHaveLength(1);

    expect((await api(owner, path, "PATCH", { enabled: false })).status).toBe(200);
    modelRequests = [];
    await chat(owner, agent, "Hi");
    expect(mcpToolNames(modelRequests[0])).toEqual([]);
  });

  it("falls back to the handshake, sessions and event streams of older servers", async () => {
    mcp = ({ rpc, headers }) => {
      if (rpc.method === "initialize") {
        const res = sse({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-06-18" } });
        res.headers.set("Mcp-Session-Id", "session-1");
        return res;
      }
      if (headers.get("Mcp-Session-Id") !== "session-1") {
        return new Response("Bad Request: no session", { status: 400 });
      }
      expect(headers.get("MCP-Protocol-Version")).toBe("2025-06-18");
      if (rpc.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      const result =
        rpc.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "old result" }] };
      return sse(
        { jsonrpc: "2.0", method: "notifications/message", params: {} },
        { jsonrpc: "2.0", id: rpc.id, result }
      );
    };
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    await connect(owner, agent);

    mcpRequests = [];
    const search = { toolCalls: [{ name: "mcp_tracker_search", args: {} }] };
    script = [search, search, { content: "Ok" }];
    await chat(owner, agent, "Search twice");
    expect(mcpRequests.map(({ rpc }) => rpc.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call",
    ]);
    expect(modelRequests[1].messages.at(-1)?.content).toContain("old result");
  });

  it("keeps choices on refresh, and turns off what is new or no longer read-only", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    const server = await connect(owner, agent);
    const path = `/agents/${agent}/mcp/${server.id}`;
    await api(owner, path, "PATCH", { enabledTools: ["search", "create_issue"] });

    tools = [tool("search", false), tool("create_issue"), tool("brand_new", true)];
    const res = await api(owner, `${path}/refresh`, "POST");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { server: AgentMcpServer };
    expect(body.server.tools.map((item) => [item.name, item.enabled])).toEqual([
      ["search", false],
      ["create_issue", true],
      ["brand_new", false],
    ]);
  });

  it("names a server after its host when the owner gives no name", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    const res = await api(owner, `/agents/${agent}/mcp`, "POST", { url: MCP_URL });
    expect(((await res.json()) as { server: AgentMcpServer }).server.name).toBe("Example");
  });

  it("does not save a server that refuses the token, redirects or is no MCP server", async () => {
    const owner = await register("owner@example.com");
    const agent = await createAgent(owner, "first_agent");
    const attempt = async () => {
      const res = await api(owner, `/agents/${agent}/mcp`, "POST", { url: MCP_URL });
      return { status: res.status, error: ((await res.json()) as { error: string }).error };
    };
    mcp = () => new Response(null, { status: 401 });
    expect(await attempt()).toEqual({ status: 502, error: "The server needs an access token" });
    mcp = () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } });
    expect((await attempt()).error).toContain("redirects");
    mcp = () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } });
    expect((await attempt()).error).toContain("did not answer like an MCP server");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM agent_mcp_servers").first("n")).toBe(0);
  });

  it("is private to the owner, limited per agent and deleted with the agent", async () => {
    const owner = await register("owner@example.com");
    const stranger = await register("stranger@example.com");
    const agent = await createAgent(owner, "first_agent");
    const server = await connect(owner, agent);
    const path = `/agents/${agent}/mcp`;

    expect((await api(stranger, path)).status).toBe(404);
    expect((await api(stranger, path, "POST", { url: MCP_URL })).status).toBe(404);
    expect((await api(stranger, `${path}/${server.id}`, "PATCH", { enabled: false })).status).toBe(404);
    expect((await api(stranger, `${path}/${server.id}/refresh`, "POST")).status).toBe(404);
    expect((await api(stranger, `${path}/${server.id}`, "DELETE")).status).toBe(404);

    await connect(owner, agent);
    await connect(owner, agent);
    expect((await api(owner, path, "POST", { url: MCP_URL })).status).toBe(409);
    expect((await api(owner, `${path}/${server.id}`, "DELETE")).status).toBe(204);

    expect((await api(owner, `/agents/${agent}`, "DELETE")).status).toBe(204);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM agent_mcp_servers").first("n")).toBe(0);
  });

  it("only accepts public https addresses", () => {
    for (const url of [
      "http://mcp.example.com",
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://2130706433/mcp",
      "https://[::1]/mcp",
      "https://db.internal/mcp",
      "https://user:pass@mcp.example.com",
      "https://mcp.example.com:8443/mcp",
      "nonsense",
    ]) {
      expect(parseMcpUrl(url).ok, url).toBe(false);
    }
    expect(parseMcpUrl(" https://mcp.example.com/mcp?k=1 ")).toMatchObject({ ok: true });
  });

  it("seals values to one context", async () => {
    const key = (await importSealKey(btoa("k".repeat(32))))!;
    const sealed = await sealText(key, "hello", "row-1");
    expect(await openText(key, sealed, "row-1")).toBe("hello");
    expect(await openText(key, sealed, "row-2")).toBeNull();
    expect(await importSealKey("short")).toBeNull();
  });
});
