import { bindings, defineConfig, exports, triggers } from "cf/config";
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
      // Adding a custom domain turns workers.dev off by default; the apps still call the API there.
      workersDev: true,
      domains: isProd ? ["assets.sisodev.com"] : [],
      // Automations: every minute the `scheduled` handler emails (and pushes) reminders that are
      // due; it also checks Expo push receipts every 15 minutes and prunes old rows hourly.
      triggers: [triggers.scheduled({ schedule: "* * * * *" })],
      exports: {
        ChatRoom: exports.durableObject({ storage: "sqlite" }),
        UserInbox: exports.durableObject({ storage: "sqlite" }),
      },
      env: {
        DB: bindings.d1({
          name: "siso-db",
          id: D1_DATABASE_ID,
        }),
        CHAT_ROOMS: bindings.durableObject({
          worker: "siso-backend",
          exportName: "ChatRoom",
        }),
        USER_INBOXES: bindings.durableObject({
          worker: "siso-backend",
          exportName: "UserInbox",
        }),
        ALLOWED_ORIGINS: bindings.text(
          isProd
            ? "https://www.sisodev.com,https://sisodev.com,https://admin.sisodev.com,http://localhost:8081"
            : "http://localhost:8081,http://localhost:8082,http://localhost:19006,http://localhost:5174"
        ),
        // Profile photos live in R2 and are served publicly by this Worker on the assets domain.
        AVATARS: bindings.r2({ name: "siso-assets" }),
        // Images inside notes live in a separate PRIVATE bucket: no public domain, no r2.dev URL.
        // Only the authenticated /api/v1/notes/:id/assets routes read or write it. Voice messages
        // are in it too, under `voice/`, behind /api/v1/chats (docs/voice-messages.md).
        NOTE_FILES: bindings.r2({ name: "siso-note-files" }),
        ASSETS_BASE_URL: bindings.text(
          isProd ? "https://assets.sisodev.com" : "http://localhost:5173"
        ),
        COOKIE_SECURE: bindings.text(isProd ? "true" : "false"),
        // Resend sender. The domain must be verified in Resend; onboarding@resend.dev only
        // delivers to the Resend account owner and is meant for local testing.
        EMAIL_FROM: bindings.text(
          isProd ? "Siso <noreply@updates.sisodev.com>" : "Siso <onboarding@resend.dev>"
        ),
        // Resend API key. Local: .dev.vars. Production: `cf workers secrets update RESEND_API_KEY`.
        RESEND_API_KEY: bindings.secret(),
        // OpenRouter API key for AI routes. Local: .dev.vars. Production: `cf workers secrets update OPENROUTER_API_KEY --type secret_text`.
        OPENROUTER_API_KEY: bindings.secret(),
        // Push notifications (docs/notifications.md). Web Push VAPID key pair from
        // `bunx @pushforge/builder vapid`: the public key is handed to browsers, the private
        // key (JWK JSON) is a secret. Local: .dev.vars. Production:
        // `cf workers secrets update VAPID_PRIVATE_KEY --type secret_text`.
        VAPID_PUBLIC_KEY: bindings.text(
          "BBCZUWISTRS1COy3iHDfPKzd-KV474_B0PeR3A6ynpxzYUK31heVHGLpKhS-4WuYdfohLb-EKkTvyQNdTobuLyQ"
        ),
        VAPID_SUBJECT: bindings.text("https://www.sisodev.com"),
        VAPID_PRIVATE_KEY: bindings.secret(),
        // Not declared here on purpose (a declared secret is required): the optional Expo access
        // token EXPO_ACCESS_TOKEN, needed once "Enhanced push security" is on at expo.dev.
        // `cf workers secrets update EXPO_ACCESS_TOKEN --type secret_text` (lib/push.ts reads it).
        // Also optional and undeclared: MCP_ENCRYPTION_KEY, 32 random bytes in base64
        // (`openssl rand -base64 32`), which encrypts the URLs and tokens of agents' MCP servers
        // (lib/agent-mcp.ts). Without it connected tools are off. Never change it once in use:
        // saved connections could not be read and would have to be added again.
        // Public Web OAuth 2.0 Client ID from Firebase/GCP project `sisodv`, used to verify
        // Google Sign-In ID tokens (`aud` claim) from iOS, Android and Web clients.
        GOOGLE_WEB_CLIENT_ID: bindings.text(
          "814614464704-1iitnrqacs51jt4268tc986i54itqih9.apps.googleusercontent.com"
        ),
      },
    },
  };
});
