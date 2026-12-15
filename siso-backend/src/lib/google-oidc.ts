import { normalizeEmail } from "./validation.ts";

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const VALID_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_SECONDS = 60;
const MAX_IAT_FUTURE_SKEW_SECONDS = 300;
const MIN_CACHE_SECONDS = 60;
const DEFAULT_CACHE_SECONDS = 3600;
const MAX_CACHE_SECONDS = 86_400;
const REFRESH_COOLDOWN_MS = 60_000;
const JWKS_FETCH_TIMEOUT_MS = 8_000;

type GoogleJwk = JsonWebKey & {
  kid?: string;
  alg?: string;
  use?: string;
  kty?: string;
};

type CachedJwks = {
  keys: Map<string, CryptoKey>;
  fetchedAtMs: number;
  expiresAtMs: number;
};

let jwksCache: CachedJwks | null = null;

export function clearGoogleJwksCache(): void {
  jwksCache = null;
}

export type VerifiedGoogleIdentity = {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
};

export type GoogleTokenVerifyResult =
  | { ok: true; identity: VerifiedGoogleIdentity }
  | { ok: false; code: "invalid_token" | "provider_unavailable"; error: string };

function decodeBase64Url(segment: string): Uint8Array | null {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    return null;
  }
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeJwtJson(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(segment);
  if (!bytes) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) {
    return DEFAULT_CACHE_SECONDS;
  }
  const match = /(?:^|,)\s*max-age=(\d+)/i.exec(cacheControl);
  if (!match) {
    return DEFAULT_CACHE_SECONDS;
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_CACHE_SECONDS;
  }
  return Math.min(MAX_CACHE_SECONDS, Math.max(MIN_CACHE_SECONDS, parsed));
}

async function fetchGoogleJwks(): Promise<CachedJwks> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(GOOGLE_JWKS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new Error(`Google JWKS HTTP ${response.status}`);
  }

  const body = (await response.json()) as { keys?: unknown };
  if (!Array.isArray(body.keys)) {
    throw new Error("Invalid Google JWKS response");
  }

  const keys = new Map<string, CryptoKey>();
  for (const rawKey of body.keys) {
    if (typeof rawKey !== "object" || rawKey === null) {
      continue;
    }
    const jwk = rawKey as GoogleJwk;
    if (jwk.kty !== "RSA" || typeof jwk.kid !== "string" || !jwk.kid) {
      continue;
    }
    if (jwk.alg && jwk.alg !== "RS256") {
      continue;
    }
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"]
      );
      keys.set(jwk.kid, cryptoKey);
    } catch {
      // Skip malformed key entries while keeping valid signing keys usable.
    }
  }

  if (keys.size === 0) {
    throw new Error("Google JWKS contained no usable RS256 keys");
  }

  const nowMs = Date.now();
  const maxAgeSeconds = parseMaxAgeSeconds(response.headers.get("Cache-Control"));
  const next: CachedJwks = {
    keys,
    fetchedAtMs: nowMs,
    expiresAtMs: nowMs + maxAgeSeconds * 1000,
  };
  jwksCache = next;
  return next;
}

async function resolveSigningKey(kid: string): Promise<CryptoKey | null> {
  const nowMs = Date.now();
  if (jwksCache && jwksCache.expiresAtMs > nowMs) {
    const cachedKey = jwksCache.keys.get(kid);
    if (cachedKey) {
      return cachedKey;
    }
    // Key rotation: refetch at most once per cooldown when an unknown kid appears.
    if (nowMs - jwksCache.fetchedAtMs < REFRESH_COOLDOWN_MS) {
      return null;
    }
  }

  const refreshed = await fetchGoogleJwks();
  return refreshed.keys.get(kid) ?? null;
}

function parseAllowedAudiences(raw: string | undefined): Set<string> {
  if (!raw) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

/**
 * Cryptographically verifies a Google OpenID Connect ID token (RS256 JWT) against
 * Google's public JWKS and validates standard OIDC claims (`iss`, `aud`, `exp`, `email_verified`).
 */
export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientIds: string | undefined
): Promise<GoogleTokenVerifyResult> {
  const audiences = parseAllowedAudiences(expectedClientIds);
  if (audiences.size === 0) {
    return {
      ok: false,
      code: "provider_unavailable",
      error: "Google sign-in is not configured on this server.",
    };
  }

  const parts = idToken.split(".");
  if (parts.length !== 3) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeJwtJson(headerB64);
  const payload = decodeJwtJson(payloadB64);
  const signature = decodeBase64Url(signatureB64);
  if (!header || !payload || !signature) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  // Validate cheap claims before hitting the network / signature verification.
  const iss = payload.iss;
  if (typeof iss !== "string" || !VALID_ISSUERS.has(iss)) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  const aud = payload.aud;
  const audMatches =
    typeof aud === "string"
      ? audiences.has(aud)
      : Array.isArray(aud) && aud.some((item) => typeof item === "string" && audiences.has(item));
  if (!audMatches) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = payload.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= nowSec - CLOCK_SKEW_SECONDS) {
    return { ok: false, code: "invalid_token", error: "Google sign-in token has expired." };
  }

  if (payload.nbf !== undefined) {
    if (
      typeof payload.nbf !== "number" ||
      !Number.isFinite(payload.nbf) ||
      payload.nbf > nowSec + CLOCK_SKEW_SECONDS
    ) {
      return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
    }
  }

  if (payload.iat !== undefined) {
    if (
      typeof payload.iat !== "number" ||
      !Number.isFinite(payload.iat) ||
      payload.iat > nowSec + MAX_IAT_FUTURE_SKEW_SECONDS
    ) {
      return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
    }
  }

  const sub = payload.sub;
  if (typeof sub !== "string" || sub.trim().length === 0 || sub.length > 255) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  if (payload.email_verified !== true || typeof payload.email !== "string") {
    return {
      ok: false,
      code: "invalid_token",
      error: "Your Google account must have a verified email address.",
    };
  }

  const email = normalizeEmail(payload.email);
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, code: "invalid_token", error: "Invalid Google account email." };
  }

  let signingKey: CryptoKey | null;
  try {
    signingKey = await resolveSigningKey(header.kid);
  } catch {
    return {
      ok: false,
      code: "provider_unavailable",
      error: "Unable to verify Google sign-in right now. Please try again.",
    };
  }

  if (!signingKey) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  let signatureValid = false;
  try {
    signatureValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      signingKey,
      signature,
      signingInput
    );
  } catch {
    signatureValid = false;
  }

  if (!signatureValid) {
    return { ok: false, code: "invalid_token", error: "Invalid Google sign-in token." };
  }

  return {
    ok: true,
    identity: {
      sub: sub.trim(),
      email,
      name: typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : null,
      picture:
        typeof payload.picture === "string" && payload.picture.trim()
          ? payload.picture.trim()
          : null,
    },
  };
}
