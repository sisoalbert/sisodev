import { Hono } from "hono";
import { ChatRoom } from "./durable-objects/chat-room.ts";
import { UserInbox } from "./durable-objects/user-inbox.ts";
import { corsMiddleware, securityHeadersMiddleware } from "./middleware/security.ts";
import { authRoutes } from "./routes/auth.ts";
import { avatarAssetRoutes, avatarRoutes } from "./routes/avatar.ts";
import { chatsRoutes } from "./routes/chats.ts";
import { notesRoutes } from "./routes/notes.ts";
import { usersRoutes } from "./routes/users.ts";
import type { AppEnv } from "./types.ts";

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

app.route("/api/v1/auth", authRoutes);
app.route("/api/v1/users", usersRoutes);
app.route("/api/v1/chats", chatsRoutes);
app.route("/api/v1/notes", notesRoutes);
app.route("/api/v1/avatar", avatarRoutes);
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

export { ChatRoom, UserInbox };
export default app;
