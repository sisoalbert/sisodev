const HASH_SCHEME = "pbkdf2_sha256";
export const OAUTH_ONLY_PASSWORD_HASH = "oauth_only";
/** Sentinel for AI agent accounts (docs/agents.md): never a valid hash, so nobody can sign in as one. */
export const AGENT_PASSWORD_HASH = "agent_only";
export const PBKDF2_ITERATIONS = 100_000;

/**
 * Returns true when the stored `users.password_hash` holds a real PBKDF2 password hash
 * (as opposed to `OAUTH_ONLY_PASSWORD_HASH` for passwordless OAuth accounts).
 */
export function hasPasswordHash(storedHash: string | null | undefined): boolean {
  return typeof storedHash === "string" && storedHash.startsWith(`${HASH_SCHEME}$`);
}
const SALT_BYTES = 16;
const DERIVED_KEY_BYTES = 32;
const SESSION_TOKEN_BYTES = 32;

// Fixed 16-byte dummy salt used only to equalize login timing when a user is not found.
const DUMMY_SALT = new Uint8Array([
  0x4f, 0x91, 0x2c, 0x7a, 0xe3, 0x18, 0xb5, 0x6d,
  0x0a, 0xc4, 0x88, 0x51, 0xf2, 0x3b, 0x9e, 0x10,
]);

const textEncoder = new TextEncoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const derivedBuffer = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations,
    },
    keyMaterial,
    DERIVED_KEY_BYTES * 8
  );

  return new Uint8Array(derivedBuffer);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBufferView | ArrayBuffer, b: ArrayBufferView | ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Hashes a password with PBKDF2-SHA256 at 100,000 iterations (the Cloudflare Workers
 * platform maximum). Never weaken iterations to fit CPU limits.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `${HASH_SCHEME}$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`;
}

/**
 * Verifies a plaintext password against a stored versioned PBKDF2-SHA256 hash using
 * constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4) {
    return false;
  }

  const [scheme, iterStr, saltB64, expectedB64] = parts;
  if (scheme !== HASH_SCHEME) {
    return false;
  }

  if (!/^\d+$/.test(iterStr)) {
    return false;
  }
  const iterations = Number.parseInt(iterStr, 10);
  // Reject weakened or unsupported iteration counts (workerd caps PBKDF2 at 100,000).
  if (iterations !== PBKDF2_ITERATIONS) {
    return false;
  }

  const salt = base64ToBytes(saltB64);
  const expected = base64ToBytes(expectedB64);
  if (!salt || !expected || salt.byteLength !== SALT_BYTES || expected.byteLength !== DERIVED_KEY_BYTES) {
    return false;
  }

  const derived = await derivePbkdf2Bits(password, salt, iterations);
  return constantTimeEqual(derived, expected);
}

/**
 * Runs a dummy PBKDF2 derivation when a user account does not exist so login response
 * timing does not leak whether an email address is registered.
 */
export async function dummyVerifyPassword(password: string): Promise<void> {
  await derivePbkdf2Bits(password, DUMMY_SALT, PBKDF2_ITERATIONS);
}

/**
 * Generates a cryptographically secure 256-bit opaque session token (base64url).
 */
export function generateSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SESSION_TOKEN_BYTES));
  return bytesToBase64Url(bytes);
}

/**
 * Constant-time comparison for two strings (e.g. hex digests).
 */
export function constantTimeEqualStrings(a: string, b: string): boolean {
  return constantTimeEqual(textEncoder.encode(a), textEncoder.encode(b));
}

const NUMERIC_CODE_DIGITS = 6;
const NUMERIC_CODE_SPACE = 10 ** NUMERIC_CODE_DIGITS;
// Largest multiple of the code space that fits in a Uint32; draws above it are rejected
// so every code is equally likely (no modulo bias).
const NUMERIC_CODE_MAX_DRAW = Math.floor(0x1_0000_0000 / NUMERIC_CODE_SPACE) * NUMERIC_CODE_SPACE;

/**
 * Generates a uniformly random zero-padded 6-digit code for emailed one-time codes.
 */
export function generateNumericCode(): string {
  const draw = new Uint32Array(1);
  do {
    crypto.getRandomValues(draw);
  } while (draw[0] >= NUMERIC_CODE_MAX_DRAW);
  return String(draw[0] % NUMERIC_CODE_SPACE).padStart(NUMERIC_CODE_DIGITS, "0");
}

/**
 * Computes a lowercase hex SHA-256 digest for hashing session tokens and rate-limit keys.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

const SEAL_VERSION = "v1";
const SEAL_KEY_BYTES = 32;
const SEAL_IV_BYTES = 12;

/** Imports a base64 256-bit key for `sealText`/`openText`; null when it is missing or malformed. */
export async function importSealKey(base64: string | undefined): Promise<CryptoKey | null> {
  const bytes = base64 ? base64ToBytes(base64.trim()) : null;
  if (!bytes || bytes.byteLength !== SEAL_KEY_BYTES) {
    return null;
  }
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * Encrypts text that must be read back later (unlike passwords and sessions, which are hashed).
 * `context` is authenticated but not stored: opening with another one fails, so a sealed value
 * cannot be moved to a different row.
 */
export async function sealText(key: CryptoKey, text: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(SEAL_IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: textEncoder.encode(context) },
    key,
    textEncoder.encode(text)
  );
  return `${SEAL_VERSION}.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(sealed))}`;
}

/** Decrypts a `sealText` value; null when the key or context is wrong or it was changed. */
export async function openText(
  key: CryptoKey,
  sealed: string,
  context: string
): Promise<string | null> {
  const [version, ivB64, dataB64] = sealed.split(".");
  const iv = base64ToBytes(ivB64 ?? "");
  const data = base64ToBytes(dataB64 ?? "");
  if (version !== SEAL_VERSION || iv?.byteLength !== SEAL_IV_BYTES || !data) {
    return null;
  }
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: textEncoder.encode(context) },
      key,
      data
    );
    return new TextDecoder().decode(opened);
  } catch {
    return null;
  }
}
