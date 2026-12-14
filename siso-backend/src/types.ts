import type { ChatRoom } from "./durable-objects/chat-room.ts";
import type { UserInbox } from "./durable-objects/user-inbox.ts";
import type { ActiveSession, AuthUser } from "./lib/sessions.ts";

export type AuthTransport = "cookie" | "bearer";

export type AppBindings = Omit<Cloudflare.Env, "CHAT_ROOMS" | "USER_INBOXES"> & {
  CHAT_ROOMS: DurableObjectNamespace<ChatRoom>;
  USER_INBOXES: DurableObjectNamespace<UserInbox>;
};

export type AppVariables = {
  user: AuthUser;
  session: ActiveSession;
  authTransport: AuthTransport;
};

export type AppEnv = {
  Bindings: AppBindings;
  Variables: AppVariables;
};
