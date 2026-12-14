import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types.ts";

export function parseAllowedOrigins(raw: string | undefined): Set<string> {
  if (!raw) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
  );
}

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();

  if (c.res.status === 101) {
    return;
  }

  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");

  if (c.env.COOKIE_SECURE === "true") {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
};

export const corsMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header("Origin");
  const allowedOrigins = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);
  const isAllowed = origin !== undefined && allowedOrigins.has(origin);

  if (c.req.method === "OPTIONS") {
    if (isAllowed) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Auth-Mode");
      c.header("Access-Control-Max-Age", "86400");
      c.header("Vary", "Origin");
    }
    return c.body(null, 204);
  }

  await next();

  if (c.res.status === 101) {
    return;
  }

  if (isAllowed) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  }
};

export const noStoreMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (c.res.status === 101) {
    return;
  }
  c.header("Cache-Control", "no-store");
  c.header("Pragma", "no-cache");
};

/**
 * Protects cookie-authenticated mutating requests against CSRF by requiring a valid
 * Origin (or Referer origin) matching ALLOWED_ORIGINS.
 */
export const requireCsrfForCookieAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("authTransport") === "cookie") {
    const allowedOrigins = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);
    const originHeader = c.req.header("Origin");
    const refererHeader = c.req.header("Referer");

    let requestOrigin: string | null = originHeader ?? null;
    if (!requestOrigin && refererHeader) {
      try {
        requestOrigin = new URL(refererHeader).origin;
      } catch {
        requestOrigin = null;
      }
    }

    if (!requestOrigin || !allowedOrigins.has(requestOrigin)) {
      return c.json({ error: "Invalid request origin" }, 403);
    }
  }

  await next();
};
