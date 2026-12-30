export const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";
export const OPENROUTER_FREE_MODEL = "openrouter/free";
const DEFAULT_SITE_URL = "https://sisodev.com";
const DEFAULT_SITE_NAME = "Siso";
/** Budget for all attempts together, so a retry cannot double the wait. */
const REQUEST_TIMEOUT_MS = 25_000;
/** Agents reply in the background and the top-end models think for longer. */
const AGENT_REQUEST_TIMEOUT_MS = 60_000;
/** `openrouter/free` picks a model per call, so one retry often lands on a working one. */
const MAX_ATTEMPTS = 2;
const LOG_TEXT_LIMIT = 300;

export type SummariseNoteParams = {
  apiKey: string;
  content: string;
  title?: string;
  siteUrl?: string;
  siteName?: string;
};

export type SummariseNoteResult =
  | { ok: true; summary: string; model: string }
  | { ok: false; status: 429 | 502; error: string };

type OpenRouterError = {
  code?: unknown;
  message?: unknown;
};

type OpenRouterChatResponse = {
  id?: unknown;
  model?: unknown;
  usage?: unknown;
  error?: OpenRouterError;
  choices?: Array<{
    finish_reason?: unknown;
    native_finish_reason?: unknown;
    error?: OpenRouterError;
    message?: {
      content?: unknown;
      reasoning?: unknown;
      tool_calls?: unknown;
    };
  }>;
};

/** Tokens and cost OpenRouter reported for a request. Null means not reported, never zero. */
export type ModelUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  /** Prompt tokens read from the provider's cache. */
  cachedTokens: number | null;
  /** Prompt tokens written to it; only some models report (and charge for) these. */
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
  /** `usage.cost` in USD, exactly as OpenRouter reports it (1 credit = $1). */
  cost: number | null;
};

/** Why a request failed, as a code: provider messages can quote the prompt, so they are not kept. */
export type ModelAttemptError =
  | "timeout"
  | "network_error"
  | "http_error"
  | "invalid_json"
  | "upstream_error"
  | "empty_response";

/** One request to OpenRouter, whatever became of it. Numbers and IDs only, never any text. */
export type ModelAttempt = {
  /** ISO time the request started. */
  startedAt: string;
  durationMs: number;
  /** 1 for the first try, 2 for the retry. */
  attempt: number;
  requestedModel: string;
  /** The model OpenRouter routed to, or null when it did not say. */
  model: string | null;
  /** OpenRouter's `gen-…` ID. */
  generationId: string | null;
  ok: boolean;
  /** Null when no response arrived. */
  httpStatus: number | null;
  error: ModelAttemptError | null;
  finishReason: string | null;
  usage: ModelUsage;
};

const MAX_ID_LENGTH = 200;

function shortText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_ID_LENGTH) : null;
}

function tokenCount(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null;
}

/** Reads `usage`, dropping anything that is not a sensible number. */
function parseUsage(value: unknown): ModelUsage {
  const usage = (value ?? {}) as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown; cache_write_tokens?: unknown } | null;
    completion_tokens_details?: { reasoning_tokens?: unknown } | null;
    cost?: unknown;
  };
  return {
    promptTokens: tokenCount(usage.prompt_tokens),
    completionTokens: tokenCount(usage.completion_tokens),
    totalTokens: tokenCount(usage.total_tokens),
    cachedTokens: tokenCount(usage.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: tokenCount(usage.prompt_tokens_details?.cache_write_tokens),
    reasoningTokens: tokenCount(usage.completion_tokens_details?.reasoning_tokens),
    cost:
      typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0
        ? usage.cost
        : null,
  };
}

/** A function call the model asked for (OpenAI-compatible shape). */
export type AgentToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

/** Keeps only well-formed function calls; anything else is dropped. */
function parseToolCalls(value: unknown): AgentToolCall[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const calls: AgentToolCall[] = [];
  value.forEach((item, index) => {
    const fn = (item as { function?: { name?: unknown; arguments?: unknown } } | null)?.function;
    if (!fn || typeof fn.name !== "string" || fn.name === "") {
      return;
    }
    const id = (item as { id?: unknown }).id;
    calls.push({
      id: typeof id === "string" && id !== "" ? id : `call_${index}`,
      type: "function",
      function: {
        name: fn.name,
        arguments:
          typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      },
    });
  });
  return calls;
}

type AttemptResult =
  | { ok: true; text: string; model: string; toolCalls: AgentToolCall[] }
  | { ok: false; status: 429 | 502; error: string; retryable: boolean };

/** User-facing errors for one kind of request. */
type ErrorLabels = { failed: string; empty: string };

const SUMMARY_ERRORS: ErrorLabels = {
  failed: "Could not summarise note right now",
  empty: "AI provider returned an empty summary",
};

const HANDWRITING_ERRORS: ErrorLabels = {
  failed: "Could not read the handwriting right now",
  empty: "AI provider returned no text",
};

type ClientParams = {
  apiKey: string;
  siteUrl?: string;
  siteName?: string;
  /** The model in the request body, for the call record. Defaults to the free router. */
  model?: string;
  timeoutMs?: number;
  /** Told about every request as it ends, including failures and retries. */
  onAttempt?: (attempt: ModelAttempt) => void;
};

function truncate(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > LOG_TEXT_LIMIT ? `${text.slice(0, LOG_TEXT_LIMIT)}…` : text;
}

function logError(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields }));
}

function buildRequestBody(params: SummariseNoteParams): string {
  const userMessage = params.title
    ? `Title: ${params.title}\n\n${params.content}`
    : params.content;

  return JSON.stringify({
    model: OPENROUTER_FREE_MODEL,
    messages: [
      {
        role: "system",
        content:
          "Summarise the user's note concisely in 2-4 sentences or short bullet points. Use plain text or basic Markdown (**bold**, *italic*, `-` bullets). Do not include a heading or preamble like 'Summary:'.",
      },
      {
        role: "user",
        content: userMessage,
      },
    ],
  });
}

async function attemptChat(
  params: ClientParams,
  body: string,
  signal: AbortSignal,
  record: ModelAttempt,
  labels: ErrorLabels
): Promise<AttemptResult> {
  const { attempt } = record;
  let response: Response;
  try {
    response = await fetch(OPENROUTER_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "HTTP-Referer": params.siteUrl ?? DEFAULT_SITE_URL,
        "X-Title": params.siteName ?? DEFAULT_SITE_NAME,
        "Content-Type": "application/json",
      },
      body,
      signal,
    });
  } catch (error) {
    record.error = signal.aborted ? "timeout" : "network_error";
    logError("openrouter_request_failed", {
      attempt,
      message: error instanceof Error ? error.message : "unknown_error",
    });
    // A timeout has used the whole budget; anything else is a transient network failure.
    return {
      ok: false,
      status: 502,
      error: "Could not reach AI provider",
      retryable: !signal.aborted,
    };
  }

  record.httpStatus = response.status;
  if (!response.ok) {
    record.error = "http_error";
    logError("openrouter_http_error", {
      attempt,
      status: response.status,
      body: truncate(await response.text().catch(() => undefined)),
    });
    if (response.status === 429) {
      return {
        ok: false,
        status: 429,
        error: "AI provider is busy. Please try again shortly",
        retryable: false,
      };
    }
    return {
      ok: false,
      status: 502,
      error: labels.failed,
      retryable: response.status >= 500,
    };
  }

  let data: OpenRouterChatResponse;
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed !== "object" || parsed === null) {
      throw new TypeError("response is not a JSON object");
    }
    data = parsed;
  } catch (error) {
    record.error = signal.aborted ? "timeout" : "invalid_json";
    logError("openrouter_invalid_json", {
      attempt,
      message: error instanceof Error ? error.message : "unknown_error",
    });
    return { ok: false, status: 502, error: "Invalid response from AI provider", retryable: true };
  }

  const choice = data.choices?.[0];
  // Read before the checks below: a response that is empty or holds an error may still have cost.
  record.model = shortText(data.model);
  record.generationId = shortText(data.id);
  record.finishReason = shortText(choice?.finish_reason);
  record.usage = parseUsage(data.usage);
  const model = record.model ?? record.requestedModel;
  const rawContent = choice?.message?.content;
  const text = typeof rawContent === "string" ? rawContent.trim() : "";
  const toolCalls = parseToolCalls(choice?.message?.tool_calls);
  // OpenRouter can report a provider failure inside a 200 response.
  const upstreamError = data.error ?? choice?.error;

  // A response that only calls tools has no text, and that is a valid answer.
  if (upstreamError || (!text && toolCalls.length === 0)) {
    record.error = upstreamError ? "upstream_error" : "empty_response";
    // Metadata only: never log the note or the model's output.
    logError(upstreamError ? "openrouter_upstream_error" : "openrouter_empty_summary", {
      attempt,
      model,
      choices: data.choices?.length ?? 0,
      finishReason: truncate(choice?.finish_reason),
      nativeFinishReason: truncate(choice?.native_finish_reason),
      contentType: rawContent === null ? "null" : typeof rawContent,
      hasReasoning: typeof choice?.message?.reasoning === "string" && choice.message.reasoning !== "",
      errorCode: truncate(upstreamError?.code),
      errorMessage: truncate(upstreamError?.message),
    });
    return {
      ok: false,
      status: 502,
      error: upstreamError ? labels.failed : labels.empty,
      retryable: true,
    };
  }

  return { ok: true, text, model, toolCalls };
}

/** Sends one chat completion, retrying once when the routed model fails or returns nothing. */
async function chat(params: ClientParams, body: string, labels: ErrorLabels): Promise<AttemptResult> {
  const signal = AbortSignal.timeout(params.timeoutMs ?? REQUEST_TIMEOUT_MS);
  let result: AttemptResult | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const started = Date.now();
    const record: ModelAttempt = {
      startedAt: new Date(started).toISOString(),
      durationMs: 0,
      attempt,
      requestedModel: params.model ?? OPENROUTER_FREE_MODEL,
      model: null,
      generationId: null,
      ok: false,
      httpStatus: null,
      error: null,
      finishReason: null,
      usage: parseUsage(null),
    };
    result = await attemptChat(params, body, signal, record, labels);
    record.ok = result.ok;
    record.durationMs = Date.now() - started;
    params.onAttempt?.(record);
    if (result.ok || !result.retryable || signal.aborted) {
      break;
    }
  }
  // MAX_ATTEMPTS >= 1, so the loop always assigns a result.
  return result as AttemptResult;
}

/**
 * Calls OpenRouter's Free Models Router (`openrouter/free`) to summarise a note,
 * retrying once when the routed model fails or returns nothing.
 */
export async function summariseNoteWithOpenRouter(
  params: SummariseNoteParams
): Promise<SummariseNoteResult> {
  const result = await chat(params, buildRequestBody(params), SUMMARY_ERRORS);
  if (result.ok) {
    return { ok: true, summary: result.text, model: result.model };
  }
  return { ok: false, status: result.status, error: result.error };
}

export type TranscribeHandwritingParams = ClientParams & {
  /** A `data:image/png;base64,…` URL of the handwriting, black on white. */
  image: string;
};

export type TranscribeHandwritingResult =
  | { ok: true; text: string; model: string }
  | { ok: false; status: 429 | 502; error: string };

/** The model's whole answer is the transcription; strip a code fence some models add. */
function cleanTranscription(text: string): string {
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text.trim());
  return (fenced ? fenced[1] : text).trim();
}

/**
 * Reads handwriting from an image with a vision model. `openrouter/free` routes requests that
 * carry an image to a free model that accepts images.
 */
export async function transcribeHandwritingWithOpenRouter(
  params: TranscribeHandwritingParams
): Promise<TranscribeHandwritingResult> {
  const body = JSON.stringify({
    model: OPENROUTER_FREE_MODEL,
    messages: [
      {
        role: "system",
        content:
          "You transcribe handwriting. Reply with exactly the text written in the image, keeping its line breaks. Do not describe the image, translate, correct spelling or add anything. If there is no readable writing, reply with an empty line.",
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Transcribe this handwriting." },
          { type: "image_url", image_url: { url: params.image } },
        ],
      },
    ],
  });
  const result = await chat(params, body, HANDWRITING_ERRORS);
  if (result.ok) {
    return { ok: true, text: cleanTranscription(result.text), model: result.model };
  }
  return { ok: false, status: result.status, error: result.error };
}

export type AgentChatTurn = { role: "user" | "assistant"; content: string };

const AGENT_ERRORS: ErrorLabels = {
  failed: "Could not get a reply right now",
  empty: "AI provider returned an empty reply",
};

/**
 * Covers the model's hidden reasoning as well as the reply: at 1000, a reasoning model could spend
 * it all thinking and return nothing. The reply itself is cut to one chat message by the room.
 */
const AGENT_MAX_TOKENS = 3000;

/** A tool the model may call (OpenAI-compatible JSON schema). */
export type AgentToolSpec = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

/** A message in a tool-using conversation. */
export type AgentToolMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: AgentToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type AgentCompletionResult =
  | { ok: true; text: string; toolCalls: AgentToolCall[]; model: string }
  | { ok: false; status: 429 | 502; error: string };

/**
 * One step of an agent's reply with tools, from the model its owner picked (lib/agent-models.ts).
 * The answer is either text, tool calls, or both.
 */
export async function agentCompletionWithOpenRouter(
  params: ClientParams & {
    model: string;
    messages: AgentToolMessage[];
    /** Sent even when none may be called: some providers need them to read earlier tool calls. */
    tools: AgentToolSpec[];
    toolChoice?: "auto" | "none";
  }
): Promise<AgentCompletionResult> {
  const body = JSON.stringify({
    model: params.model,
    max_tokens: AGENT_MAX_TOKENS,
    messages: params.messages,
    tools: params.tools,
    tool_choice: params.toolChoice ?? "auto",
  });
  const result = await chat(
    { ...params, timeoutMs: params.timeoutMs ?? AGENT_REQUEST_TIMEOUT_MS },
    body,
    AGENT_ERRORS
  );
  if (result.ok) {
    return { ok: true, text: result.text, toolCalls: result.toolCalls, model: result.model };
  }
  return { ok: false, status: result.status, error: result.error };
}
