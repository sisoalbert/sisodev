import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const D1_DATABASE_ID = "3d3e853e-4aac-4296-9b4a-061e421248f4";

export default defineConfig(({ mode }) => {
  const isProd = mode === "production";

  return {
    worker: {
      name: "siso-backend",
      compatibilityDate: "2026-12-03",
      entrypoint,
      observability: {
        enabled: true,
        traces: {
          enabled: true,
        },
      },
      env: {
        DB: bindings.d1({
          name: "siso-db",
          id: D1_DATABASE_ID,
        }),
        ALLOWED_ORIGINS: bindings.text(
          isProd
            ? "https://www.sisodev.com,https://sisodev.com,http://localhost:8081"
            : "http://localhost:8081,http://localhost:19006"
        ),
        COOKIE_SECURE: bindings.text(isProd ? "true" : "false"),
        // Resend sender. The domain must be verified in Resend; onboarding@resend.dev only
        // delivers to the Resend account owner and is meant for local testing.
        EMAIL_FROM: bindings.text(
          isProd ? "Siso <noreply@updates.sisodev.com>" : "Siso <onboarding@resend.dev>"
        ),
        // Resend API key. Local: .dev.vars. Production: `cf workers secrets update RESEND_API_KEY`.
        RESEND_API_KEY: bindings.secret(),
      },
    },
  };
});
