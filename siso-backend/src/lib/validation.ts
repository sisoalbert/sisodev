export const MAX_BODY_BYTES = 4096;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_EMAIL_LENGTH = 254;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export type BoundedJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Safely reads a JSON body up to MAX_BODY_BYTES without buffering unbounded input.
 */
export async function readBoundedJson(request: Request): Promise<BoundedJsonResult> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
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
      if (totalBytes > MAX_BODY_BYTES) {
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

  const rawText = new TextDecoder().decode(merged);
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
