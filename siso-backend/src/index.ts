import { Hono } from "hono";
import { ChatRoom } from "./durable-objects/chat-room.ts";
import { UserInbox } from "./durable-objects/user-inbox.ts";
import { corsMiddleware, securityHeadersMiddleware } from "./middleware/security.ts";
import { adminRoutes } from "./routes/admin.ts";
import { agentNotesRoutes } from "./routes/agent-notes.ts";
import { agentsRoutes } from "./routes/agents.ts";
import { aiRoutes } from "./routes/ai.ts";
import { authRoutes } from "./routes/auth.ts";
import { avatarAssetRoutes, avatarRoutes } from "./routes/avatar.ts";
import { chatsRoutes } from "./routes/chats.ts";
import { pruneAgentModelCalls } from "./lib/agent-costs.ts";
import { pruneAgentActivity } from "./lib/agent-trace.ts";
import { pruneAuditEvents } from "./lib/audit.ts";
import { pruneNotifications } from "./lib/notifications.ts";
import { checkPushReceipts } from "./lib/push.ts";
import { runDueReminders, runReminderFollowUps } from "./lib/reminders.ts";
import { noteAssetRoutes } from "./routes/note-assets.ts";
import { notesRoutes } from "./routes/notes.ts";
import { notificationsRoutes } from "./routes/notifications.ts";
import { remindersRoutes } from "./routes/reminders.ts";
import { usersRoutes } from "./routes/users.ts";
import type { AppBindings, AppEnv } from "./types.ts";

const app = new Hono<AppEnv>();

app.use("*", securityHeadersMiddleware);
app.use("*", corsMiddleware);

app.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ status: "ok", database: "ok" }, 200);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "health_check_failed",
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
    return c.json({ status: "error", database: "unavailable" }, 503);
  }
});

app.route("/api/v1/admin", adminRoutes);
app.route("/api/v1/agents", agentsRoutes);
app.route("/api/v1/agent-notes", agentNotesRoutes);
app.route("/api/v1/ai", aiRoutes);
app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/users", usersRoutes);
app.route("/api/v1/chats", chatsRoutes);
// Registered first: `/:id/assets/*` is more specific than the notes routes.
app.route("/api/v1/notes", noteAssetRoutes);
app.route("/api/v1/notes", notesRoutes);
app.route("/api/v1/avatar", avatarRoutes);
app.route("/api/v1/reminders", remindersRoutes);
app.route("/api/v1/notifications", notificationsRoutes);
app.route("/avatars", avatarAssetRoutes);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((error, c) => {
  console.error(
    JSON.stringify({
      event: "unhandled_error",
      path: c.req.path,
      method: c.req.method,
      message: error instanceof Error ? error.message : "unknown_error",
    })
  );
  return c.json({ error: "Internal server error" }, 500);
});

/**
 * Cron Trigger handler (schedule in cloudflare.config.ts). Runs the automations that are due:
 * reminders and the follow-ups of unanswered ones every minute, checking Expo push receipts every 15 minutes, and
 * pruning old audit events, notifications, agent counters and model call records once an hour.
 */
async function scheduled(controller: ScheduledController, env: AppBindings): Promise<void> {
  const now = new Date(controller.scheduledTime);
  const result = await runDueReminders(env, now);
  if (result.due > 0) {
    console.log(JSON.stringify({ event: "reminders_run", cron: controller.cron, ...result }));
  }
  const followUps = await runReminderFollowUps(env, now);
  if (followUps.due > 0) {
    console.log(JSON.stringify({ event: "reminder_follow_ups_run", ...followUps }));
  }

  if (now.getUTCMinutes() % 15 === 0) {
    const receipts = await checkPushReceipts(env, now);
    if (receipts.checked > 0) {
      console.log(JSON.stringify({ event: "push_receipts_checked", ...receipts }));
    }
  }

  // Housekeeping once an hour, not every minute, to keep D1 reads down.
  if (now.getUTCMinutes() === 0) {
    const pruned = await pruneAuditEvents(env.DB, now);
    if (pruned > 0) {
      console.log(JSON.stringify({ event: "audit_events_pruned", count: pruned }));
    }
    const prunedNotifications = await pruneNotifications(env.DB, now);
    if (prunedNotifications > 0) {
      console.log(JSON.stringify({ event: "notifications_pruned", count: prunedNotifications }));
    }
    const prunedActivity = await pruneAgentActivity(env.DB, now);
    if (prunedActivity > 0) {
      console.log(JSON.stringify({ event: "agent_activity_pruned", count: prunedActivity }));
    }
    const prunedCalls = await pruneAgentModelCalls(env.DB, now);
    if (prunedCalls > 0) {
      console.log(JSON.stringify({ event: "agent_model_calls_pruned", count: prunedCalls }));
    }
  }
}

export { ChatRoom, UserInbox };
export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<AppBindings>;
