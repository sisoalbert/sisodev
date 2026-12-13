import type { AvatarContentType } from "./images.ts";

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
