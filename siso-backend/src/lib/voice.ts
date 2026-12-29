/**
 * Voice messages in chats (docs/voice-messages.md). The recording is in the private R2 bucket
 * `NOTE_FILES` under `voice/`; what the room stores with the message is `StoredVoice`, and clients
 * only ever see `VoiceMessage`, never the R2 key.
 */

/** `text` of a voice message: what previews, notifications and older app versions show. */
export const VOICE_MESSAGE_TEXT = "🎤 Voice message";
/** Five minutes at the recorders' 128 kbps is about 5 MB. */
export const MAX_VOICE_BYTES = 8 * 1024 * 1024;
export const MAX_VOICE_SECONDS = 300;
const MAX_WAVEFORM_LEVELS = 100;
const MAX_WAVEFORM_LEVEL = 31;

export type VoiceMime = "audio/webm" | "audio/mp4" | "audio/ogg" | "audio/wav";

/** File extension per type; the transcription API reads the format from the file name. */
export const VOICE_EXTENSION: Record<VoiceMime, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
};

/** `null` in chats between people, which are never transcribed. */
export type TranscriptionStatus = "pending" | "done" | "failed" | null;

export type VoiceMessage = {
  mime: VoiceMime;
  bytes: number;
  /** Seconds, as measured by the recorder. */
  duration: number;
  /** Up to 100 levels, 0-31. */
  waveform: number[];
  transcriptionStatus: TranscriptionStatus;
  transcription: string | null;
};

export type StoredVoice = VoiceMessage & { key: string };

export type VoiceUpdate = { messageId: string; audio: VoiceMessage };

export function voiceKey(conversationId: string): string {
  return `voice/${conversationId}/${crypto.randomUUID()}`;
}

export function toVoiceMessage({ key: _key, ...voice }: StoredVoice): VoiceMessage {
  return voice;
}

/** Identifies a recording by its magic bytes; the client's Content-Type is never trusted. */
export function detectVoiceType(bytes: Uint8Array): VoiceMime | null {
  if (bytes.length < 12) {
    return null;
  }
  const ascii = (start: number) => String.fromCharCode(...bytes.subarray(start, start + 4));
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "audio/webm";
  }
  if (ascii(4) === "ftyp") {
    return "audio/mp4";
  }
  if (ascii(0) === "OggS") {
    return "audio/ogg";
  }
  if (ascii(0) === "RIFF" && ascii(8) === "WAVE") {
    return "audio/wav";
  }
  return null;
}

/** Parses `duration` (seconds); `null` when it is missing or out of range. */
export function parseVoiceDuration(value: string | undefined): number | null {
  const seconds = value ? Number(value) : Number.NaN;
  // A little slack: the recorder stops itself at the limit, not exactly on it.
  return Number.isFinite(seconds) && seconds > 0 && seconds <= MAX_VOICE_SECONDS + 5
    ? Math.round(seconds * 10) / 10
    : null;
}

/** Parses `waveform` (`0,12,31,…`). It is decoration, so anything malformed is just left out. */
export function parseWaveform(value: string | undefined): number[] {
  if (!value || !/^\d{1,2}(,\d{1,2})*$/.test(value)) {
    return [];
  }
  return value
    .split(",")
    .slice(0, MAX_WAVEFORM_LEVELS)
    .map((level) => Math.min(MAX_WAVEFORM_LEVEL, Number(level)));
}
