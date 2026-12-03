import type { ActiveSession, AuthUser } from "./lib/sessions.ts";

export type AuthTransport = "cookie" | "bearer";

export type AppVariables = {
  user: AuthUser;
  session: ActiveSession;
  authTransport: AuthTransport;
};

export type AppEnv = {
  Bindings: Cloudflare.Env;
  Variables: AppVariables;
};
