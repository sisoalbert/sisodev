import type { ModelAttempt } from "./openrouter.ts";
import { VOICE_EXTENSION, type VoiceMime } from "./voice.ts";

/** Speech to text for voice messages sent to an agent (docs/voice-messages.md). */
export const TRANSCRIPTION_API_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
/** Accepts every format the recorders make (WebM, M4A) and detects the language itself. */
export const TRANSCRIPTION_MODEL = "openai/whisper-large-v3-turbo";
/** For both attempts together. */
const TIMEOUT_MS = 45_000;
const MAX_ATTEMPTS = 2;
const MAX_TRANSCRIPTION_LENGTH = 8000;

export type TranscriptionResult = { ok: true; text: string } | { ok: false; error: string };

type TranscriptionResponse = {
  text?: unknown;
  usage?: {
    input_tokens?: unknown;
    output_tokens?: unknown;
    total_tokens?: unknown;
    cost?: unknown;
  };
};

function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function tokens(value: unknown): number | null {
  return Number.isSafeInteger(value) ? amount(value) : null;
}

/**
 * Turns a recording into text, retrying once after a network or server error. Every request is
 * reported to `onAttempt` so its cost is recorded like any other model call. Never throws, and
 * never logs what was said.
 */
export async function transcribeVoice(params: {
  apiKey: string;
  audio: ArrayBuffer;
  mime: VoiceMime;
  onAttempt?: (attempt: ModelAttempt) => void;
}): Promise<TranscriptionResult> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let failure = "transcription failed";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const started = Date.now();
    const record: ModelAttempt = {
      startedAt: new Date(started).toISOString(),
      durationMs: 0,
      attempt,
      requestedModel: TRANSCRIPTION_MODEL,
      model: null,
      generationId: null,
      ok: false,
      httpStatus: null,
      error: null,
      finishReason: null,
      usage: {
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        cachedTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
        cost: null,
      },
    };
    let text: string | null = null;
    let retryable = true;
    try {
      const form = new FormData();
      form.append("model", TRANSCRIPTION_MODEL);
      form.append(
        "file",
        new File([params.audio], `voice.${VOICE_EXTENSION[params.mime]}`, { type: params.mime })
      );
      const response = await fetch(TRANSCRIPTION_API_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${params.apiKey}` },
        body: form,
        signal,
      });
      record.httpStatus = response.status;
      record.generationId = response.headers.get("X-Generation-Id")?.slice(0, 200) ?? null;
      if (!response.ok) {
        await response.body?.cancel();
        record.error = "http_error";
        retryable = response.status >= 500;
      } else {
        let data: TranscriptionResponse | null = null;
        try {
          data = (await response.json()) as TranscriptionResponse | null;
        } catch {
          record.error = signal.aborted ? "timeout" : "invalid_json";
        }
        if (data) {
          record.model = TRANSCRIPTION_MODEL;
          record.usage.promptTokens = tokens(data.usage?.input_tokens);
          record.usage.completionTokens = tokens(data.usage?.output_tokens);
          record.usage.totalTokens = tokens(data.usage?.total_tokens);
          record.usage.cost = amount(data.usage?.cost);
          text = typeof data.text === "string" ? data.text.trim() : "";
          if (!text) {
            // Silence: asking again would only cost more.
            record.error = "empty_response";
            retryable = false;
          }
        }
      }
    } catch {
      record.error = signal.aborted ? "timeout" : "network_error";
    }

    record.ok = Boolean(text);
    record.durationMs = Date.now() - started;
    params.onAttempt?.(record);
    if (text) {
      return { ok: true, text: text.slice(0, MAX_TRANSCRIPTION_LENGTH) };
    }
    failure = `transcription failed: ${record.error ?? "unknown"}`;
    console.error(
      JSON.stringify({
        event: "voice_transcription_failed",
        attempt,
        error: record.error,
        status: record.httpStatus,
      })
    );
    if (!retryable || signal.aborted) {
      break;
    }
  }
  return { ok: false, error: failure };
}
