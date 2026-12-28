import { DEFAULT_AGENT_MODEL, findAgentModel } from "./agent-models.ts";
import { type CanvasFormat, validateCanvasContent } from "./canvas.ts";

export const MAX_BODY_BYTES = 4096;
export const MAX_OAUTH_BODY_BYTES = 8192;
export const MAX_ID_TOKEN_LENGTH = 6144;
/** Canvas notes carry pen strokes, so a note body may be far larger than other requests. */
export const MAX_NOTE_BODY_BYTES = 1024 * 1024;
export const MAX_SUMMARISE_BODY_BYTES = 256 * 1024;
/** A handwriting image is a 1-bit PNG of at most 1024 px a side (≈ 180 KB as base64). */
export const MAX_HANDWRITING_IMAGE_LENGTH = 300_000;
export const MAX_HANDWRITING_BODY_BYTES = MAX_HANDWRITING_IMAGE_LENGTH + 1024;
export const MAX_AVATAR_BYTES = 256 * 1024;
export const MAX_NOTE_TITLE_LENGTH = 120;
export const MAX_NOTE_CONTENT_LENGTH = 250_000;
/** Plain text sent to the model for a summary. */
export const MAX_SUMMARISE_CONTENT_LENGTH = 50_000;
export const NOTE_PREVIEW_LENGTH = 200;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_EMAIL_LENGTH = 254;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export type BoundedBytesResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Safely reads a raw body up to `maxBytes` without buffering unbounded input.
 */
export async function readBoundedBytes(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number
): Promise<BoundedBytesResult> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, status: 413, error: "Request payload too large" };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, error: "Request body is required" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Request payload too large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (merged.byteLength === 0) {
    return { ok: false, status: 400, error: "Request body is required" };
  }
  return { ok: true, bytes: merged };
}

export type BoundedJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Safely reads a JSON body up to `maxBytes` (default MAX_BODY_BYTES) without buffering unbounded input.
 */
export async function readBoundedJson(
  request: Request,
  maxBytes: number = MAX_BODY_BYTES
): Promise<BoundedJsonResult> {
  const result = await readBoundedBytes(request, maxBytes);
  if (!result.ok) {
    return result;
  }

  const rawText = new TextDecoder().decode(result.bytes);
  if (!rawText.trim()) {
    return { ok: false, status: 400, error: "Request body is required" };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload" };
  }
}

export type AuthValidationResult =
  | { ok: true; email: string; password: string }
  | { ok: false; error: string };

export function validateCredentials(
  body: unknown,
  mode: "register" | "login"
): AuthValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.email !== "string" || typeof record.password !== "string") {
    return { ok: false, error: "Email and password are required" };
  }

  const email = normalizeEmail(record.email);
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    return { ok: false, error: "A valid email address is required" };
  }

  const password = record.password;
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    };
  }

  if (mode === "register" && password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    };
  }

  if (mode === "login" && password.length === 0) {
    return { ok: false, error: "Password is required" };
  }

  return { ok: true, email, password };
}

const CODE_REGEX = /^\d{6}$/;

function validateNewPassword(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  }
  return null;
}

export type EmailOnlyValidationResult =
  | { ok: true; email: string }
  | { ok: false; error: string };

export function validateEmailOnly(body: unknown): EmailOnlyValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.email !== "string") {
    return { ok: false, error: "A valid email address is required" };
  }

  const email = normalizeEmail(record.email);
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    return { ok: false, error: "A valid email address is required" };
  }

  return { ok: true, email };
}

export type CodeOnlyValidationResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

export function validateCodeOnly(body: unknown): CodeOnlyValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const code = (body as Record<string, unknown>).code;
  if (typeof code !== "string" || !CODE_REGEX.test(code.trim())) {
    return { ok: false, error: "Enter the 6-digit code from your email" };
  }

  return { ok: true, code: code.trim() };
}

export type ResetPasswordValidationResult =
  | { ok: true; email: string; code: string; newPassword: string }
  | { ok: false; error: string };

export function validateResetPassword(body: unknown): ResetPasswordValidationResult {
  const emailResult = validateEmailOnly(body);
  if (!emailResult.ok) {
    return emailResult;
  }

  const codeResult = validateCodeOnly(body);
  if (!codeResult.ok) {
    return codeResult;
  }

  const newPassword = (body as Record<string, unknown>).newPassword;
  if (typeof newPassword !== "string") {
    return { ok: false, error: "A new password is required" };
  }

  const passwordError = validateNewPassword(newPassword);
  if (passwordError) {
    return { ok: false, error: passwordError };
  }

  return { ok: true, email: emailResult.email, code: codeResult.code, newPassword };
}

export type GoogleAuthValidationResult =
  | { ok: true; idToken: string }
  | { ok: false; error: string };

export function validateGoogleAuth(body: unknown): GoogleAuthValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const raw = (body as Record<string, unknown>).idToken;
  if (typeof raw !== "string") {
    return { ok: false, error: "Google ID token is required" };
  }

  const idToken = raw.trim();
  if (idToken.length === 0 || idToken.length > MAX_ID_TOKEN_LENGTH) {
    return { ok: false, error: "Invalid Google ID token" };
  }

  return { ok: true, idToken };
}

export type DeleteAccountConfirmationResult =
  | { ok: true; kind: "password"; password: string }
  | { ok: true; kind: "google"; googleIdToken: string }
  | { ok: false; error: string };

export function validateDeleteAccountConfirmation(
  body: unknown
): DeleteAccountConfirmationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.googleIdToken === "string") {
    const googleIdToken = record.googleIdToken.trim();
    if (googleIdToken.length === 0 || googleIdToken.length > MAX_ID_TOKEN_LENGTH) {
      return { ok: false, error: "Invalid Google confirmation token" };
    }
    return { ok: true, kind: "google", googleIdToken };
  }

  const passwordResult = validatePasswordConfirmation(body);
  if (!passwordResult.ok) {
    return passwordResult;
  }
  return { ok: true, kind: "password", password: passwordResult.password };
}

export type PasswordOnlyValidationResult =
  | { ok: true; password: string }
  | { ok: false; error: string };

export function validatePasswordConfirmation(body: unknown): PasswordOnlyValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.password !== "string" || record.password.length === 0) {
    return { ok: false, error: "Current password is required" };
  }

  if (record.password.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    };
  }

  return { ok: true, password: record.password };
}

export type NoteFormat = "markdown" | CanvasFormat;
const NOTE_FORMATS = new Set<string>(["markdown", "canvas_v1", "canvas_v2"]);

export type NoteInputValidationResult =
  | {
      ok: true;
      title?: string;
      content?: string;
      format?: NoteFormat;
      preview?: string;
      /** Ids of the images a canvas_v2 document lists in `assets`; set whenever content is sent. */
      assetIds?: string[];
    }
  | { ok: false; error: string };

/**
 * Validates a create/update note body. All fields are optional; the caller decides what is
 * required. `format` describes `content`, so it is only accepted together with it, and content
 * sent without a format is Markdown (what clients before canvas notes send). When content is
 * present the result also carries its plain-text `preview` for the notes list.
 */
export function validateNoteInput(body: unknown): NoteInputValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  const result: {
    ok: true;
    title?: string;
    content?: string;
    format?: NoteFormat;
    preview?: string;
    assetIds?: string[];
  } = { ok: true };

  if (record.title !== undefined) {
    if (typeof record.title !== "string") {
      return { ok: false, error: "Title must be a string" };
    }
    const title = record.title.trim();
    if (title.length === 0) {
      return { ok: false, error: "Title cannot be empty" };
    }
    if (title.length > MAX_NOTE_TITLE_LENGTH) {
      return { ok: false, error: `Title must be at most ${MAX_NOTE_TITLE_LENGTH} characters` };
    }
    result.title = title;
  }

  if (record.format !== undefined) {
    if (typeof record.format !== "string" || !NOTE_FORMATS.has(record.format)) {
      return { ok: false, error: "Format must be 'markdown', 'canvas_v1' or 'canvas_v2'" };
    }
    if (record.content === undefined) {
      return { ok: false, error: "Format can only be sent together with content" };
    }
  }

  if (record.content !== undefined) {
    if (typeof record.content !== "string") {
      return { ok: false, error: "Content must be a string" };
    }
    if (record.content.length > MAX_NOTE_CONTENT_LENGTH) {
      return {
        ok: false,
        error: `Content must be at most ${MAX_NOTE_CONTENT_LENGTH} characters`,
      };
    }
    const format = (record.format ?? "markdown") as NoteFormat;
    if (format !== "markdown") {
      const canvas = validateCanvasContent(record.content, format, NOTE_PREVIEW_LENGTH);
      if (!canvas.ok) {
        return canvas;
      }
      result.preview = canvas.preview;
      result.assetIds = canvas.assetIds;
    } else {
      result.preview = record.content.slice(0, NOTE_PREVIEW_LENGTH);
      result.assetIds = [];
    }
    result.content = record.content;
    result.format = format;
  }

  return result;
}

export const MIN_USERNAME_LENGTH = 3;
export const MAX_USERNAME_LENGTH = 20;
const USERNAME_REGEX = /^[a-z0-9_]+$/;
export const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "root",
  "support",
  "help",
  "system",
  "siso",
  "sisodev",
  "staff",
  "moderator",
  "security",
  "null",
  "undefined",
]);

export type ProfileValidationResult =
  | { ok: true; username: string }
  | { ok: false; error: string };

/**
 * Validates `PATCH /auth/me`. `username` is trimmed and lowercased. Every account always has a
 * username (it is auto-assigned from the email), so it can be changed but never cleared.
 */
export function validateProfileUpdate(body: unknown): ProfileValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const raw = (body as Record<string, unknown>).username;
  if (raw === undefined) {
    return { ok: false, error: "Provide a username to update" };
  }
  if (raw === null) {
    return { ok: false, error: "Username can't be empty" };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Username must be a string" };
  }

  const username = raw.trim().toLowerCase();
  if (username === "") {
    return { ok: false, error: "Username can't be empty" };
  }
  if (username.length < MIN_USERNAME_LENGTH || username.length > MAX_USERNAME_LENGTH) {
    return {
      ok: false,
      error: `Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters`,
    };
  }
  if (!USERNAME_REGEX.test(username)) {
    return { ok: false, error: "Username can only contain letters, numbers and underscores" };
  }
  if (RESERVED_USERNAMES.has(username)) {
    return { ok: false, error: "That username is not available" };
  }

  return { ok: true, username };
}

export const MAX_AGENT_BODY_BYTES = 16 * 1024;
export const MAX_AGENT_NAME_LENGTH = 40;
export const MAX_AGENT_DESCRIPTION_LENGTH = 120;
export const MAX_AGENT_INSTRUCTIONS_LENGTH = 2000;
/** Accent color keys for agent avatars; the client maps each to a hex value. */
export const AGENT_COLORS = ["blue", "purple", "green", "amber", "red", "sky"] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];
/** Number of frog eye sets in assets/frog-svg/eyes (indexes 0 to 12). */
export const AGENT_EYE_COUNT = 13;

export type AgentInputValidationResult =
  | {
      ok: true;
      name: string;
      handle: string;
      description: string;
      instructions: string;
      color: AgentColor;
      eyes: number;
      model: string;
    }
  | { ok: false; error: string };

function optionalText(
  record: Record<string, unknown>,
  key: string,
  label: string,
  max: number
): { ok: true; value: string } | { ok: false; error: string } {
  const raw = record[key];
  if (raw === undefined || raw === null) {
    return { ok: true, value: "" };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: `${label} must be a string` };
  }
  const value = raw.trim();
  if (value.length > max) {
    return { ok: false, error: `${label} must be at most ${max} characters` };
  }
  return { ok: true, value };
}

/** Validates `POST /agents`. The handle becomes the agent's username (same rules, `@` allowed). */
export function validateAgentInput(body: unknown): AgentInputValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;

  if (typeof record.name !== "string" || record.name.trim() === "") {
    return { ok: false, error: "Give your agent a name" };
  }
  const name = record.name.trim();
  if (name.length > MAX_AGENT_NAME_LENGTH) {
    return { ok: false, error: `Name must be at most ${MAX_AGENT_NAME_LENGTH} characters` };
  }

  if (typeof record.handle !== "string") {
    return { ok: false, error: "Give your agent a @username" };
  }
  const handle = record.handle.trim().replace(/^@/, "").toLowerCase();
  if (handle.length < MIN_USERNAME_LENGTH || handle.length > MAX_USERNAME_LENGTH) {
    return {
      ok: false,
      error: `Username must be ${MIN_USERNAME_LENGTH}-${MAX_USERNAME_LENGTH} characters`,
    };
  }
  if (!USERNAME_REGEX.test(handle)) {
    return { ok: false, error: "Username can only contain letters, numbers and underscores" };
  }
  if (RESERVED_USERNAMES.has(handle)) {
    return { ok: false, error: "That username is not available" };
  }

  const description = optionalText(record, "description", "Description", MAX_AGENT_DESCRIPTION_LENGTH);
  if (!description.ok) {
    return description;
  }
  const instructions = optionalText(
    record,
    "instructions",
    "Instructions",
    MAX_AGENT_INSTRUCTIONS_LENGTH
  );
  if (!instructions.ok) {
    return instructions;
  }

  const color = record.color;
  if (typeof color !== "string" || !(AGENT_COLORS as readonly string[]).includes(color)) {
    return { ok: false, error: "Pick one of the available colors" };
  }

  const eyes = record.eyes;
  if (typeof eyes !== "number" || !Number.isInteger(eyes) || eyes < 0 || eyes >= AGENT_EYE_COUNT) {
    return { ok: false, error: "Pick one of the available eyes" };
  }

  // Optional: app versions from before the model picker do not send one.
  const model = validateAgentModel(record.model ?? DEFAULT_AGENT_MODEL);
  if (!model.ok) {
    return model;
  }

  return {
    ok: true,
    name,
    handle,
    description: description.value,
    instructions: instructions.value,
    color: color as AgentColor,
    eyes,
    model: model.model,
  };
}

export function validateAgentModel(
  value: unknown
): { ok: true; model: string } | { ok: false; error: string } {
  const model = findAgentModel(value);
  return model
    ? { ok: true, model: model.id }
    : { ok: false, error: "Pick one of the available models" };
}

export const MAX_CHAT_MESSAGE_LENGTH = 4000;
export const MAX_CHAT_BODY_BYTES = 16 * 1024;
export const MAX_CLIENT_ID_LENGTH = 100;

export type DirectChatValidationResult =
  | { ok: true; peerUserId: string }
  | { ok: false; error: string };

export function validateDirectChatInput(body: unknown): DirectChatValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const peerUserId = (body as Record<string, unknown>).peerUserId;
  if (typeof peerUserId !== "string" || peerUserId.trim().length === 0 || peerUserId.length > 100) {
    return { ok: false, error: "A valid peerUserId is required" };
  }

  return { ok: true, peerUserId: peerUserId.trim() };
}

export type ChatMessageValidationResult =
  | { ok: true; text: string; clientId: string | null }
  | { ok: false; error: string };

export function validateChatMessageInput(body: unknown): ChatMessageValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.text !== "string") {
    return { ok: false, error: "Message text is required" };
  }

  const text = record.text.trim();
  if (text.length === 0) {
    return { ok: false, error: "Message cannot be empty" };
  }
  if (text.length > MAX_CHAT_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `Message must be at most ${MAX_CHAT_MESSAGE_LENGTH} characters`,
    };
  }

  let clientId: string | null = null;
  if (record.clientId !== undefined && record.clientId !== null) {
    if (typeof record.clientId !== "string") {
      return { ok: false, error: "clientId must be a string" };
    }
    const trimmed = record.clientId.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_CLIENT_ID_LENGTH) {
      return { ok: false, error: "Invalid clientId" };
    }
    clientId = trimmed;
  }

  return { ok: true, text, clientId };
}

export type MarkReadValidationResult =
  | { ok: true; readSeq: number }
  | { ok: false; error: string };

export function validateMarkReadInput(body: unknown): MarkReadValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const readSeq = (body as Record<string, unknown>).readSeq;
  if (typeof readSeq !== "number" || !Number.isInteger(readSeq) || readSeq < 0) {
    return { ok: false, error: "readSeq must be a non-negative integer" };
  }

  return { ok: true, readSeq };
}

/** Longest emoji sequences (families, flags of regions) are well under this. */
const MAX_EMOJI_LENGTH = 40;
const SINGLE_EMOJI = /^\p{RGI_Emoji}$/v;

export type ReactionValidationResult =
  | { ok: true; emoji: string; active: boolean }
  | { ok: false; error: string };

export function validateReactionInput(body: unknown): ReactionValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const { emoji, active } = body as Record<string, unknown>;
  if (typeof emoji !== "string" || emoji.length > MAX_EMOJI_LENGTH || !SINGLE_EMOJI.test(emoji)) {
    return { ok: false, error: "emoji must be a single emoji" };
  }
  if (typeof active !== "boolean") {
    return { ok: false, error: "active must be a boolean" };
  }
  return { ok: true, emoji, active };
}

export type WsTicketValidationResult =
  | { ok: true; scope: "inbox" }
  | { ok: true; scope: "room"; conversationId: string }
  | { ok: false; error: string };

export function validateWsTicketInput(body: unknown): WsTicketValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (record.scope === "inbox") {
    return { ok: true, scope: "inbox" };
  }

  if (record.scope === "room") {
    if (
      typeof record.conversationId !== "string" ||
      record.conversationId.trim().length === 0 ||
      record.conversationId.length > 100
    ) {
      return { ok: false, error: "A valid conversationId is required for room scope" };
    }
    return { ok: true, scope: "room", conversationId: record.conversationId.trim() };
  }

  return { ok: false, error: "scope must be 'inbox' or 'room'" };
}

export type SummariseInputValidationResult =
  | { ok: true; content: string; title?: string }
  | { ok: false; error: string };

export function validateSummariseInput(body: unknown): SummariseInputValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.content !== "string") {
    return { ok: false, error: "Note content is required" };
  }

  const content = record.content.trim();
  if (content.length === 0) {
    return { ok: false, error: "Note content cannot be empty" };
  }
  if (record.content.length > MAX_SUMMARISE_CONTENT_LENGTH) {
    return {
      ok: false,
      error: `Content must be at most ${MAX_SUMMARISE_CONTENT_LENGTH} characters`,
    };
  }

  let title: string | undefined;
  if (record.title !== undefined) {
    if (typeof record.title !== "string") {
      return { ok: false, error: "Title must be a string" };
    }
    const trimmedTitle = record.title.trim();
    if (trimmedTitle.length > MAX_NOTE_TITLE_LENGTH) {
      return { ok: false, error: `Title must be at most ${MAX_NOTE_TITLE_LENGTH} characters` };
    }
    if (trimmedTitle.length > 0) {
      title = trimmedTitle;
    }
  }

  return { ok: true, content, title };
}

const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

export type HandwritingInputValidationResult =
  | { ok: true; image: string }
  | { ok: false; error: string };

/** Validates `POST /ai/handwriting`: `{ image }`, a base64 PNG `data:` URL. */
export function validateHandwritingInput(body: unknown): HandwritingInputValidationResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const { image } = body as Record<string, unknown>;
  if (typeof image !== "string" || !image.startsWith(PNG_DATA_URL_PREFIX)) {
    return { ok: false, error: "Image must be a PNG data URL" };
  }
  if (image.length > MAX_HANDWRITING_IMAGE_LENGTH) {
    return { ok: false, error: "Image is too large" };
  }
  const data = image.slice(PNG_DATA_URL_PREFIX.length);
  // "iVBORw0KGgo" is the base64 of the PNG signature.
  if (data.length % 4 !== 0 || !BASE64_REGEX.test(data) || !data.startsWith("iVBORw0KGgo")) {
    return { ok: false, error: "Image must be a PNG data URL" };
  }
  return { ok: true, image };
}
