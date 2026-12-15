import { type AvatarContentType, detectImageType } from "./images.ts";
import { MAX_AVATAR_BYTES, readBoundedBytes } from "./validation.ts";

const EXTENSIONS: Record<AvatarContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const CONTENT_TYPES: Record<string, AvatarContentType> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const GOOGLE_AVATAR_FETCH_TIMEOUT_MS = 4_000;
const GOOGLE_AVATAR_MAX_REDIRECTS = 2;

/** `<32 hex chars>.<ext>`: the part of the object key after `avatars/`. */
export const AVATAR_FILE_PATTERN = /^[0-9a-f]{32}\.(jpg|png|webp)$/;

export const AVATAR_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Each upload gets a fresh unguessable key, so URLs can be cached forever and never collide. */
export function newAvatarKey(contentType: AvatarContentType): string {
  const random = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `avatars/${hex}.${EXTENSIONS[contentType]}`;
}

export function contentTypeForAvatarFile(file: string): AvatarContentType | null {
  const extension = file.split(".").pop() ?? "";
  return CONTENT_TYPES[extension] ?? null;
}

export function avatarUrl(assetsBaseUrl: string, key: string | null): string | null {
  return key ? `${assetsBaseUrl.replace(/\/+$/, "")}/${key}` : null;
}

/** Strict SSRF allowlist: only HTTPS URLs on Google's user-content CDN without custom ports/creds. */
export function isAllowedGoogleAvatarUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === "googleusercontent.com" || host.endsWith(".googleusercontent.com");
}

function upgradeGoogleAvatarSize(rawUrl: string): string {
  // Google ID tokens default to `=s96-c`; request 256 px square so avatars look sharp on retina displays.
  return rawUrl.replace(/=s\d+(-c)?$/i, "=s256-c");
}

async function fetchGoogleAvatarResponse(initialUrl: string): Promise<Response | null> {
  let currentUrl = upgradeGoogleAvatarSize(initialUrl);

  for (let hop = 0; hop <= GOOGLE_AVATAR_MAX_REDIRECTS; hop += 1) {
    if (!isAllowedGoogleAvatarUrl(currentUrl)) {
      return null;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), GOOGLE_AVATAR_FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location");
      if (!location) {
        return null;
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response.ok ? response : null;
  }

  return null;
}

/**
 * Best-effort import of a Google profile picture into the public R2 `AVATARS` bucket.
 * Validates the host allowlist, size cap (256 KB), and image magic bytes; returns `null`
 * on any error so sign-in never fails because of an upstream avatar fetch.
 */
export async function importGoogleAvatar(
  bucket: R2Bucket,
  pictureUrl: string | null
): Promise<string | null> {
  if (!pictureUrl || !isAllowedGoogleAvatarUrl(pictureUrl)) {
    return null;
  }

  try {
    const response = await fetchGoogleAvatarResponse(pictureUrl);
    if (!response) {
      return null;
    }

    const bounded = await readBoundedBytes(response, MAX_AVATAR_BYTES);
    if (!bounded.ok) {
      return null;
    }

    const contentType = detectImageType(bounded.bytes);
    if (!contentType) {
      return null;
    }

    const key = newAvatarKey(contentType);
    await bucket.put(key, bounded.bytes, {
      httpMetadata: { contentType, cacheControl: AVATAR_CACHE_CONTROL },
    });
    return key;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "google_avatar_import_failed",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
    return null;
  }
}
