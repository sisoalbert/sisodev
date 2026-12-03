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
