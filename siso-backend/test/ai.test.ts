import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPENROUTER_API_URL, OPENROUTER_FREE_MODEL } from "../src/lib/openrouter.ts";

const AUTH = "http://localhost/api/v1/auth";
const AI = "http://localhost/api/v1/ai";
const PASSWORD = "StrongPassword123!";

let ipCounter = 0;

async function register(email: string): Promise<string> {
  ipCounter += 1;
  const res = await SELF.fetch(`${AUTH}/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `198.51.100.${ipCounter % 250}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { sessionToken: string }).sessionToken;
}

describe("ai routes", () => {
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    ipCounter = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM notes"),
      env.DB.prepare("DELETE FROM email_tokens"),
      env.DB.prepare("DELETE FROM sessions"),
      env.DB.prepare("DELETE FROM rate_limits"),
      env.DB.prepare("DELETE FROM users"),
    ]);
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("reports healthy on GET /api/v1/ai/health", async () => {
    const res = await SELF.fetch(`${AI}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      configured: true,
      model: OPENROUTER_FREE_MODEL,
    });
  });

  it("requires authentication on POST /api/v1/ai/summarise", async () => {
    const res = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Some note text" }),
    });
    expect(res.status).toBe(401);
  });

  it("validates note content on POST /api/v1/ai/summarise", async () => {
    const token = await register("ai-validate@example.com");

    const empty = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ content: "   " }),
    });
    expect(empty.status).toBe(400);

    const missing = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);
  });

  it("calls OpenRouter free router and returns the summary", async () => {
    const token = await register("ai-ok@example.com");
    const captured: {
      headers: Headers | null;
      body: { model?: string; messages?: Array<{ role: string; content: string }> } | null;
    } = { headers: null, body: null };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      captured.headers = new Headers(init?.headers);
      captured.body = JSON.parse(String(init?.body)) as typeof captured.body;
      return new Response(
        JSON.stringify({
          model: "google/gemma-3-27b-it:free",
          choices: [{ message: { content: "- Key point one\n- Key point two" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const res = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Meeting", content: "We discussed roadmap and deadlines." }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      summary: "- Key point one\n- Key point two",
      model: "google/gemma-3-27b-it:free",
    });

    expect(captured.headers?.get("Authorization")).toBe("Bearer or_test_key");
    expect(captured.headers?.get("HTTP-Referer")).toBe("https://sisodev.com");
    expect(captured.headers?.get("X-Title")).toBe("Siso");
    expect(captured.body?.model).toBe(OPENROUTER_FREE_MODEL);
    expect(captured.body?.messages?.at(-1)?.content).toContain("Meeting");
    expect(captured.body?.messages?.at(-1)?.content).toContain("We discussed roadmap and deadlines.");
  });

  it("handles OpenRouter errors gracefully", async () => {
    const token = await register("ai-fail@example.com");

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
    }) as typeof fetch;

    const rateLimited = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ content: "Note text" }),
    });
    expect(rateLimited.status).toBe(429);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      return new Response("upstream failure", { status: 500 });
    }) as typeof fetch;

    const failed = await SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ content: "Note text" }),
    });
    expect(failed.status).toBe(502);
  });

  function mockOpenRouter(responses: Array<() => Response>): { calls: number } {
    const counter = { calls: 0 };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== OPENROUTER_API_URL) {
        return realFetch(input, init);
      }
      const next = responses[Math.min(counter.calls, responses.length - 1)];
      counter.calls += 1;
      return next();
    }) as typeof fetch;
    return counter;
  }

  function summarise(token: string): Promise<Response> {
    return SELF.fetch(`${AI}/summarise`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ content: "Note text" }),
    });
  }

  const json = (body: unknown) => () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  it("retries once when OpenRouter returns an empty summary", async () => {
    const token = await register("ai-empty-retry@example.com");
    const counter = mockOpenRouter([
      json({
        model: "some/reasoning-model:free",
        choices: [{ finish_reason: "length", message: { content: "", reasoning: "thinking…" } }],
      }),
      json({ model: "google/gemma-3-27b-it:free", choices: [{ message: { content: "Recovered" } }] }),
    ]);

    const res = await summarise(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ summary: "Recovered", model: "google/gemma-3-27b-it:free" });
    expect(counter.calls).toBe(2);
  });

  it("treats an error inside a 200 response as a failure and gives up after one retry", async () => {
    const token = await register("ai-inbody-error@example.com");
    const counter = mockOpenRouter([
      json({
        model: "some/model:free",
        choices: [
          {
            finish_reason: "error",
            error: { code: 502, message: "Provider returned error" },
            message: { content: null },
          },
        ],
      }),
    ]);

    const res = await summarise(token);
    expect(res.status).toBe(502);
    expect(counter.calls).toBe(2);
  });

  it("does not retry when OpenRouter rate-limits", async () => {
    const token = await register("ai-no-retry-429@example.com");
    const counter = mockOpenRouter([() => new Response("slow down", { status: 429 })]);

    const res = await summarise(token);
    expect(res.status).toBe(429);
    expect(counter.calls).toBe(1);
  });
});
