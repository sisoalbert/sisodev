import { env, runDurableObjectAlarm, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/lib/chats.ts";
import { OPENROUTER_API_URL } from "../src/lib/openrouter.ts";
import { TRANSCRIPTION_API_URL, TRANSCRIPTION_MODEL } from "../src/lib/transcription.ts";
import { VOICE_MESSAGE_TEXT } from "../src/lib/voice.ts";

const API = "http://localhost/api/v1";
let ipCounter = 0;

async function register(email: string): Promise<{ id: string; token: string }> {
  ipCounter += 1;
  const res = await SELF.fetch(`${API}/auth/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Auth-Mode": "bearer",
      "CF-Connecting-IP": `198.51.100.${(ipCounter % 240) + 1}`,
    },
    body: JSON.stringify({ email, password: "StrongPassword123!" }),
  });
  const body = (await res.json()) as { sessionToken: string; user: { id: string } };
  return { id: body.user.id, token: body.sessionToken };
}

function api(path: string, token: string, method = "GET", body?: unknown): Promise<Response> {
  return SELF.fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Enough of a WebM file for the format check. */
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(7)]);

function sendVoice(
  token: string,
  chatId: string,
  query: Record<string, string> = {},
  bytes: Uint8Array = WEBM
): Promise<Response> {
  const params = new URLSearchParams({
    clientId: "voice-client-1",
    duration: "3.24",
    waveform: "0,12,31",
    ...query,
  });
  return SELF.fetch(`${API}/chats/${chatId}/voice?${params}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "audio/webm" },
    body: bytes,
  });
}

async function openChat(token: string, peerUserId: string): Promise<string> {
  const res = await api("/chats/direct", token, "POST", { peerUserId });
  return ((await res.json()) as { conversation: { id: string } }).conversation.id;
}

async function openAgentChat(token: string): Promise<{ chatId: string; agentId: string }> {
  const res = await api("/agents", token, "POST", {
    name: "Helper",
    handle: "voice_helper",
    color: "blue",
    eyes: 1,
  });
  const agentId = ((await res.json()) as { agent: { userId: string } }).agent.userId;
  return { agentId, chatId: await openChat(token, agentId) };
}

/** Oldest first. */
async function messagesOf(token: string, chatId: string): Promise<ChatMessage[]> {
  const res = await api(`/chats/${chatId}/messages`, token);
  return ((await res.json()) as { messages: ChatMessage[] }).messages.reverse();
}

const recordings = async (chatId: string) =>
  (await env.NOTE_FILES.list({ prefix: `voice/${chatId}/` })).objects;

const runAlarm = (chatId: string) => runDurableObjectAlarm(env.CHAT_ROOMS.getByName(chatId));

describe("voice messages", () => {
  const realFetch = globalThis.fetch;
  let transcriptions: Array<{ model: unknown; name: string; type: string; size: number }>;
  let modelRequests: Array<{ messages: Array<{ role: string; content: string }> }>;
  let transcriptionReply: () => Response;

  beforeEach(async () => {
    transcriptions = [];
    modelRequests = [];
    transcriptionReply = () =>
      Response.json({ text: " What is the capital of Kenya? ", usage: { seconds: 3, cost: 0.002 } });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === TRANSCRIPTION_API_URL) {
        const form = init?.body as FormData;
        const file = form.get("file") as unknown as File;
        transcriptions.push({
          model: form.get("model"),
          name: file.name,
          type: file.type,
          size: file.size,
        });
        return transcriptionReply();
      }
      if (url === OPENROUTER_API_URL) {
        modelRequests.push(JSON.parse(String(init?.body)));
        return Response.json({
          model: "mock/model",
          choices: [{ message: { content: "Nairobi." } }],
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    await env.DB.batch(
      [
        "agent_model_calls",
        "user_ai_spend",
        "conversations",
        "notifications",
        "agents",
        "email_tokens",
        "sessions",
        "rate_limits",
        "users",
      ].map((table) => env.DB.prepare(`DELETE FROM ${table}`))
    );
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("stores the recording privately and serves it to both people only", async () => {
    const [ann, ben, eve] = [
      await register("ann@example.com"),
      await register("ben@example.com"),
      await register("eve@example.com"),
    ];
    const chatId = await openChat(ann.token, ben.id);

    const sent = await sendVoice(ann.token, chatId);
    expect(sent.status).toBe(201);
    const { message } = (await sent.json()) as { message: ChatMessage };
    expect(message).toMatchObject({
      text: VOICE_MESSAGE_TEXT,
      clientId: "voice-client-1",
      audio: {
        mime: "audio/webm",
        bytes: WEBM.length,
        duration: 3.2,
        waveform: [0, 12, 31],
        transcription: null,
        transcriptionStatus: null,
      },
    });
    expect(JSON.stringify(message)).not.toContain("voice/");
    expect((await messagesOf(ben.token, chatId))[0].audio).toEqual(message.audio);

    const path = `/chats/${chatId}/messages/${message.id}/audio`;
    for (const { token } of [ann, ben]) {
      const res = await api(path, token);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("audio/webm");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(WEBM);
    }
    expect((await api(path, eve.token)).status).toBe(404);
    expect((await SELF.fetch(`${API}${path}`)).status).toBe(401);
    expect((await sendVoice(eve.token, chatId)).status).toBe(404);
    // Recordings between people never reach an AI provider.
    expect(transcriptions).toEqual([]);
  });

  it("keeps one message and one recording when a send is retried", async () => {
    const ann = await register("ann@example.com");
    const ben = await register("ben@example.com");
    const chatId = await openChat(ann.token, ben.id);

    const first = (await (await sendVoice(ann.token, chatId)).json()) as { message: ChatMessage };
    const retry = await sendVoice(ann.token, chatId);
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { message: ChatMessage }).message.id).toBe(first.message.id);
    expect(await messagesOf(ann.token, chatId)).toHaveLength(1);
    expect(await recordings(chatId)).toHaveLength(1);
    expect((await api(`/chats/${chatId}/messages/${first.message.id}/audio`, ann.token)).status).toBe(200);
  });

  it("rejects bad input without storing anything", async () => {
    const ann = await register("ann@example.com");
    const ben = await register("ben@example.com");
    const chatId = await openChat(ann.token, ben.id);

    expect((await sendVoice(ann.token, chatId, { clientId: "" })).status).toBe(400);
    expect((await sendVoice(ann.token, chatId, { duration: "0" })).status).toBe(400);
    expect((await sendVoice(ann.token, chatId, { duration: "900" })).status).toBe(400);
    const html = new TextEncoder().encode("<html><script>alert(1)</script>");
    expect((await sendVoice(ann.token, chatId, {}, html)).status).toBe(400);
    const huge = new Uint8Array(8 * 1024 * 1024 + 1);
    huge.set(WEBM);
    expect((await sendVoice(ann.token, chatId, {}, huge)).status).toBe(413);
    expect(await recordings(chatId)).toHaveLength(0);
    expect(await messagesOf(ann.token, chatId)).toHaveLength(0);
  });

  it("transcribes a voice message to an agent and answers what was said", async () => {
    const owner = await register("owner@example.com");
    const { chatId, agentId } = await openAgentChat(owner.token);

    const sent = (await (await sendVoice(owner.token, chatId)).json()) as { message: ChatMessage };
    expect(sent.message.audio?.transcriptionStatus).toBe("pending");
    await runAlarm(chatId);

    expect(transcriptions).toEqual([
      { model: TRANSCRIPTION_MODEL, name: "voice.webm", type: "audio/webm", size: WEBM.length },
    ]);
    expect(modelRequests).toHaveLength(1);
    expect(modelRequests[0].messages.at(-1)?.content).toMatch(
      /^\[Sent .+\] \(voice message, transcribed\) What is the capital of Kenya\?$/
    );

    const [voice, reply] = await messagesOf(owner.token, chatId);
    expect(voice.audio).toMatchObject({
      transcriptionStatus: "done",
      transcription: "What is the capital of Kenya?",
    });
    expect(reply).toMatchObject({ senderId: agentId, text: "Nairobi." });

    // The next reply reuses the stored text.
    await api(`/chats/${chatId}/messages`, owner.token, "POST", { text: "And of Ghana?" });
    await runAlarm(chatId);
    expect(transcriptions).toHaveLength(1);
    expect(modelRequests[1].messages[1].content).toContain("What is the capital of Kenya?");
  });

  it("counts the transcription's cost towards the owner's limit", async () => {
    const owner = await register("owner@example.com");
    const { chatId } = await openAgentChat(owner.token);
    await sendVoice(owner.token, chatId);
    await runAlarm(chatId);

    await expect
      .poll(async () =>
        (await env.DB.prepare("SELECT cost FROM user_ai_spend WHERE user_id = ?1")
          .bind(owner.id)
          .first<{ cost: number }>())?.cost
      )
      .toBeCloseTo(0.002);
    const call = await env.DB.prepare(
      "SELECT call_index, ok FROM agent_model_calls WHERE requested_model = ?1"
    )
      .bind(TRANSCRIPTION_MODEL)
      .first();
    expect(call).toEqual({ call_index: 0, ok: 1 });
  });

  it("does not transcribe at the monthly limit", async () => {
    const owner = await register("owner@example.com");
    const { chatId } = await openAgentChat(owner.token);
    await env.DB.prepare("UPDATE users SET ai_limit_cents = 0 WHERE id = ?1").bind(owner.id).run();
    await sendVoice(owner.token, chatId);
    await runAlarm(chatId);
    expect(transcriptions).toEqual([]);
    expect((await messagesOf(owner.token, chatId))[1].text).toContain("AI limit");
  });

  it("says so when a voice message cannot be transcribed", async () => {
    const owner = await register("owner@example.com");
    const { chatId } = await openAgentChat(owner.token);

    transcriptionReply = () => new Response("down", { status: 503 });
    await sendVoice(owner.token, chatId);
    await runAlarm(chatId);
    // Retried once, then the model is not asked to answer nothing.
    expect(transcriptions).toHaveLength(2);
    expect(modelRequests).toHaveLength(0);
    let messages = await messagesOf(owner.token, chatId);
    expect(messages[0].audio?.transcriptionStatus).toBe("failed");
    expect(messages[1].text).toContain("couldn't make out that voice message");

    // Silence is not retried.
    transcriptionReply = () => Response.json({ text: "" });
    await sendVoice(owner.token, chatId, { clientId: "voice-client-2" });
    await runAlarm(chatId);
    expect(transcriptions).toHaveLength(3);

    await api(`/chats/${chatId}/messages`, owner.token, "POST", { text: "I'll type then" });
    await runAlarm(chatId);
    messages = await messagesOf(owner.token, chatId);
    expect(messages.at(-1)?.text).toBe("Nairobi.");
    expect(modelRequests[0].messages.some((m) => m.content.includes("could not be transcribed"))).toBe(true);
  });

  it("deletes the recording with its message and with the chat", async () => {
    const owner = await register("owner@example.com");
    const { chatId, agentId } = await openAgentChat(owner.token);
    const { message } = (await (await sendVoice(owner.token, chatId)).json()) as { message: ChatMessage };
    await sendVoice(owner.token, chatId, { clientId: "voice-client-2" });
    expect(await recordings(chatId)).toHaveLength(2);

    expect((await api(`/chats/${chatId}/messages/${message.id}`, owner.token, "DELETE")).status).toBe(204);
    await expect.poll(async () => (await recordings(chatId)).length).toBe(1);
    expect((await api(`/chats/${chatId}/messages/${message.id}/audio`, owner.token)).status).toBe(404);

    expect((await api(`/agents/${agentId}`, owner.token, "DELETE")).status).toBe(204);
    await expect.poll(async () => (await recordings(chatId)).length).toBe(0);
  });
});
