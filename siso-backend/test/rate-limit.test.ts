import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { D1RateLimiter } from "../src/lib/rate-limit.ts";

type Row = { count: number; reset_at: number };

async function readRow(key: string): Promise<Row | null> {
  return env.DB.prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?1")
    .bind(key)
    .first<Row>();
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM rate_limits").run();
});

describe("D1RateLimiter.consume", () => {
  it("allows exactly `limit` requests per window, then rejects", async () => {
    const limiter = new D1RateLimiter(env.DB);
    for (let i = 1; i <= 3; i += 1) {
      const status = await limiter.consume("test:a", 3, 60);
      expect(status.allowed).toBe(true);
      expect(status.remaining).toBe(3 - i);
    }

    const rejected = await limiter.consume("test:a", 3, 60);
    expect(rejected.allowed).toBe(false);
    expect(rejected.remaining).toBe(0);
    expect(rejected.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(rejected.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("does not write to D1 once the limit is reached", async () => {
    const limiter = new D1RateLimiter(env.DB);
    for (let i = 0; i < 2; i += 1) {
      await limiter.consume("test:b", 2, 60);
    }
    const before = await readRow("test:b");
    expect(before?.count).toBe(2);

    // A looping client: every call after the limit must leave the row exactly as it was
    // (the old upsert kept incrementing, costing 2 rows written per rejected request).
    for (let i = 0; i < 25; i += 1) {
      const status = await limiter.consume("test:b", 2, 60);
      expect(status.allowed).toBe(false);
    }

    expect(await readRow("test:b")).toEqual(before);
  });

  it("starts a new window once the old one has expired", async () => {
    const limiter = new D1RateLimiter(env.DB);
    await limiter.consume("test:c", 1, 60);
    expect((await limiter.consume("test:c", 1, 60)).allowed).toBe(false);

    await env.DB.prepare("UPDATE rate_limits SET reset_at = ?2 WHERE key = ?1")
      .bind("test:c", Math.floor(Date.now() / 1000) - 1)
      .run();

    const status = await limiter.consume("test:c", 1, 60);
    expect(status.allowed).toBe(true);
    expect((await readRow("test:c"))?.count).toBe(1);
  });

  it("keeps keys independent", async () => {
    const limiter = new D1RateLimiter(env.DB);
    await limiter.consume("test:d", 1, 60);
    expect((await limiter.consume("test:d", 1, 60)).allowed).toBe(false);
    expect((await limiter.consume("test:e", 1, 60)).allowed).toBe(true);
  });
});

describe("D1RateLimiter.check", () => {
  it("blocks once failures reach the limit and is read-only", async () => {
    const limiter = new D1RateLimiter(env.DB);
    expect((await limiter.check("test:f", 2)).allowed).toBe(true);

    await limiter.consume("test:f", 2, 60);
    expect((await limiter.check("test:f", 2)).allowed).toBe(true);
    await limiter.consume("test:f", 2, 60);

    const blocked = await limiter.check("test:f", 2);
    expect(blocked.allowed).toBe(false);
    expect((await readRow("test:f"))?.count).toBe(2);
  });
});
