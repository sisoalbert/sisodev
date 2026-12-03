import { describe, expect, it } from "vitest";
import {
  PBKDF2_ITERATIONS,
  dummyVerifyPassword,
  generateSessionToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../src/lib/crypto.ts";

describe("Web Crypto password hashing & tokens", () => {
  it("hashes and verifies passwords using PBKDF2-SHA256 at 100,000 iterations", async () => {
    const startHash = performance.now();
    const hashA = await hashPassword("CorrectHorseBatteryStaple!");
    const hashDurationMs = performance.now() - startHash;

    const hashB = await hashPassword("CorrectHorseBatteryStaple!");

    expect(hashA).not.toBe(hashB);
    expect(hashA.startsWith(`pbkdf2_sha256$${PBKDF2_ITERATIONS}$`)).toBe(true);

    const startVerify = performance.now();
    const valid = await verifyPassword("CorrectHorseBatteryStaple!", hashA);
    const verifyDurationMs = performance.now() - startVerify;

    expect(valid).toBe(true);
    expect(await verifyPassword("WrongPassword123!", hashA)).toBe(false);

    // Record workerd local timing baseline for pre-deployment CPU review
    console.info(
      JSON.stringify({
        benchmark: "pbkdf2_sha256_100k_workerd",
        hashDurationMs: Number(hashDurationMs.toFixed(2)),
        verifyDurationMs: Number(verifyDurationMs.toFixed(2)),
      })
    );
  });

  it("rejects malformed or weakened password hashes", async () => {
    const validHash = await hashPassword("StrongPassword123!");
    const [, , salt, digest] = validHash.split("$");

    // Weakened iteration count must be rejected
    expect(await verifyPassword("StrongPassword123!", `pbkdf2_sha256$1000$${salt}$${digest}`)).toBe(
      false
    );
    // Unsupported scheme
    expect(await verifyPassword("StrongPassword123!", `sha256$100000$${salt}$${digest}`)).toBe(
      false
    );
    // Missing segments / invalid base64
    expect(await verifyPassword("StrongPassword123!", "not-a-valid-hash")).toBe(false);
    expect(await verifyPassword("StrongPassword123!", "pbkdf2_sha256$100000$***$***")).toBe(false);
  });

  it("runs dummyVerifyPassword without throwing", async () => {
    await expect(dummyVerifyPassword("SomePassword123!")).resolves.toBeUndefined();
  });

  it("generates unique URL-safe session tokens and deterministic SHA-256 hex digests", async () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();

    expect(t1).not.toBe(t2);
    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const h1 = await sha256Hex(t1);
    const h2 = await sha256Hex(t1);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });
});
