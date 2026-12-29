import { Hono } from "hono";
import { deleteNoteForOwner, getNoteForOwner, listNotesForOwner } from "../lib/agent-notes.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

/**
 * Notes written by the owner's AI agents (lib/agent-notes.ts). The owner reads and deletes them
 * here; only the agent writes them, with its tools.
 */
export const agentNotesRoutes = new Hono<AppEnv>();

agentNotesRoutes.use("*", noStoreMiddleware);
agentNotesRoutes.use("*", requireAuth);

agentNotesRoutes.get("/", async (c) => {
  const notes = await listNotesForOwner(c.env.DB, c.get("user").id, c.req.query("agentId"));
  return c.json({ notes }, 200);
});

agentNotesRoutes.get("/:id", async (c) => {
  const note = await getNoteForOwner(c.env.DB, c.get("user").id, c.req.param("id"));
  return note ? c.json({ note }, 200) : c.json({ error: "Note not found" }, 404);
});

agentNotesRoutes.delete("/:id", requireCsrfForCookieAuth, async (c) => {
  const deleted = await deleteNoteForOwner(c.env.DB, c.get("user").id, c.req.param("id"));
  return deleted ? c.body(null, 204) : c.json({ error: "Note not found" }, 404);
});
