import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrationsPath = path.join(import.meta.dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);
  // A throwaway VAPID key pair so web push requests can really be built and encrypted in tests.
  const vapid = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const vapidPrivateJwk = await crypto.subtle.exportKey("jwk", vapid.privateKey);

  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            RESEND_API_KEY: "re_test_key",
            OPENROUTER_API_KEY: "or_test_key",
            VAPID_PRIVATE_KEY: JSON.stringify(vapidPrivateJwk),
            EXPO_ACCESS_TOKEN: "expo_test_token",
            MCP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts", "./test/mock-resend.ts"],
    },
  };
});
