import { Hono } from "hono";
import {
  OPENROUTER_FREE_MODEL,
  summariseNoteWithOpenRouter,
  transcribeHandwritingWithOpenRouter,
} from "../lib/openrouter.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import {
  MAX_HANDWRITING_BODY_BYTES,
  MAX_SUMMARISE_BODY_BYTES,
  readBoundedJson,
  validateHandwritingInput,
  validateSummariseInput,
} from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

export const aiRoutes = new Hono<AppEnv>();

aiRoutes.use("*", noStoreMiddleware);

aiRoutes.get("/health", (c) => {
  const configured = Boolean(c.env.OPENROUTER_API_KEY?.trim());
  if (!configured) {
    return c.json(
      { status: "error", configured: false, model: OPENROUTER_FREE_MODEL },
      503
    );
  }
  return c.json({ status: "ok", configured: true, model: OPENROUTER_FREE_MODEL }, 200);
});

aiRoutes.post("/summarise", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const apiKey = c.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ error: "AI service is not configured" }, 503);
  }

  const parsed = await readBoundedJson(c.req.raw, MAX_SUMMARISE_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateSummariseInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const limiter = new D1RateLimiter(c.env.DB);
  const rate = await limiter.consume(
    `ai_summarise:user:${user.id}`,
    RATE_LIMITS.aiSummariseUser.limit,
    RATE_LIMITS.aiSummariseUser.windowSeconds
  );
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    return c.json({ error: "Too many summary requests. Please try again later" }, 429);
  }

  const result = await summariseNoteWithOpenRouter({
    apiKey,
    title: validated.title,
    content: validated.content,
  });

  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }

  return c.json({ summary: result.summary, model: result.model }, 200);
});

/**
 * Handwriting to text: the client renders the selected strokes as a black-and-white PNG and a
 * vision model transcribes it. The image is not stored or logged.
 */
aiRoutes.post("/handwriting", requireAuth, requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const apiKey = c.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    return c.json({ error: "AI service is not configured" }, 503);
  }

  const parsed = await readBoundedJson(c.req.raw, MAX_HANDWRITING_BODY_BYTES);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const validated = validateHandwritingInput(parsed.data);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }

  const limiter = new D1RateLimiter(c.env.DB);
  const rate = await limiter.consume(
    `ai_handwriting:user:${user.id}`,
    RATE_LIMITS.aiHandwritingUser.limit,
    RATE_LIMITS.aiHandwritingUser.windowSeconds
  );
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    return c.json({ error: "Too many handwriting requests. Please try again later" }, 429);
  }

  const result = await transcribeHandwritingWithOpenRouter({ apiKey, image: validated.image });
  if (!result.ok) {
    return c.json({ error: result.error }, result.status);
  }
  return c.json({ text: result.text, model: result.model }, 200);
});
