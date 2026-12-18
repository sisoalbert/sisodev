import type { MiddlewareHandler } from "hono";
import { SESSION_COOKIE_NAME, validateSession } from "../lib/sessions.ts";
import type { AppEnv, AuthTransport } from "../types.ts";

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const key = pair.slice(0, eqIndex).trim();
    if (key === name) {
      const value = pair.slice(eqIndex + 1).trim();
      return value || null;
    }
  }
  return null;
}

export function extractAuthToken(
  request: Request
): { token: string; transport: AuthTransport } | null {
  const cookieToken = parseCookie(request.headers.get("Cookie") ?? undefined, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { token: cookieToken, transport: "cookie" };
  }

  const authHeader = request.headers.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      return { token: bearerToken, transport: "bearer" };
    }
  }

  return null;
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const extracted = extractAuthToken(c.req.raw);
  if (!extracted) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const result = await validateSession(c.env.DB, extracted.token, c.env.ASSETS_BASE_URL);
  if (!result) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  c.set("user", result.user);
  c.set("session", result.session);
  c.set("authTransport", extracted.transport);

  await next();
};

/**
 * Admin-only routes (siso-admin, docs/admin.md). Runs after `requireAuth` and reads the role
 * fresh from D1 on every request, so demoting an admin takes effect at once. Non-admins get a
 * 403 that does not say what the route is.
 */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const row = await c.env.DB.prepare("SELECT role FROM users WHERE id = ?1")
    .bind(c.get("user").id)
    .first<{ role: string }>();
  if (row?.role !== "admin") {
    return c.json({ error: "Forbidden" }, 403);
  }
  await next();
};
