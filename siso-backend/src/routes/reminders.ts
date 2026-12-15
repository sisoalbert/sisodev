import { Hono } from "hono";
import {
  MAX_REMINDERS_PER_USER,
  type ReminderRow,
  toReminder,
  validateReminderInput,
} from "../lib/reminders.ts";
import { readBoundedJson } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

const COLUMNS = "id, title, notes, remind_at, repeat, status, last_sent_at, created_at, updated_at";

export const remindersRoutes = new Hono<AppEnv>();

remindersRoutes.use("*", noStoreMiddleware);
remindersRoutes.use("*", requireAuth);

// Upcoming reminders first (soonest at the top), then finished ones (most recent first).
remindersRoutes.get("/", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT ${COLUMNS} FROM reminders WHERE user_id = ?1
      ORDER BY status = 'scheduled' DESC,
               CASE WHEN status = 'scheduled' THEN remind_at END ASC,
               remind_at DESC
      LIMIT ?2`
  )
    .bind(user.id, MAX_REMINDERS_PER_USER)
    .all<ReminderRow>();

  return c.json({ reminders: results.map(toReminder) }, 200);
});

remindersRoutes.post("/", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  if (!user.emailVerified) {
    return c.json({ error: "Verify your email to use reminders" }, 403);
  }

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const now = new Date();
  const validated = validateReminderInput(parsed.data, now);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }
  if (validated.title === undefined || validated.remindAt === undefined) {
    return c.json({ error: "title and remindAt are required" }, 400);
  }

  const countRow = await c.env.DB.prepare(
    "SELECT COUNT(*) AS count FROM reminders WHERE user_id = ?1"
  )
    .bind(user.id)
    .first<{ count: number }>();
  if ((countRow?.count ?? 0) >= MAX_REMINDERS_PER_USER) {
    return c.json(
      { error: `You can have at most ${MAX_REMINDERS_PER_USER} reminders. Delete old ones first.` },
      409
    );
  }

  const nowIso = now.toISOString();
  const row: ReminderRow = {
    id: crypto.randomUUID(),
    title: validated.title,
    notes: validated.notes ?? "",
    remind_at: validated.remindAt,
    repeat: validated.repeat ?? "none",
    status: "scheduled",
    last_sent_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await c.env.DB.prepare(
    `INSERT INTO reminders (id, user_id, title, notes, remind_at, repeat, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', ?7, ?7)`
  )
    .bind(row.id, user.id, row.title, row.notes, row.remind_at, row.repeat, nowIso)
    .run();

  return c.json({ reminder: toReminder(row) }, 201);
});

// Editing the time (re)schedules the reminder, so a sent or failed one can be reused.
remindersRoutes.patch("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");

  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }

  const now = new Date();
  const validated = validateReminderInput(parsed.data, now);
  if (!validated.ok) {
    return c.json({ error: validated.error }, 400);
  }
  const { title, notes, remindAt, repeat } = validated;
  if (title === undefined && notes === undefined && remindAt === undefined && repeat === undefined) {
    return c.json({ error: "Provide title, notes, remindAt or repeat to update" }, 400);
  }

  const row = await c.env.DB.prepare(
    `UPDATE reminders
        SET title = COALESCE(?3, title),
            notes = COALESCE(?4, notes),
            remind_at = COALESCE(?5, remind_at),
            repeat = COALESCE(?6, repeat),
            status = CASE WHEN ?5 IS NULL THEN status ELSE 'scheduled' END,
            updated_at = ?7
      WHERE id = ?1 AND user_id = ?2
      RETURNING ${COLUMNS}`
  )
    .bind(
      c.req.param("id"),
      user.id,
      title ?? null,
      notes ?? null,
      remindAt ?? null,
      repeat ?? null,
      now.toISOString()
    )
    .first<ReminderRow>();

  if (!row) {
    return c.json({ error: "Reminder not found" }, 404);
  }
  return c.json({ reminder: toReminder(row) }, 200);
});

remindersRoutes.delete("/:id", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const result = await c.env.DB.prepare("DELETE FROM reminders WHERE id = ?1 AND user_id = ?2")
    .bind(c.req.param("id"), user.id)
    .run();

  if (result.meta.changes === 0) {
    return c.json({ error: "Reminder not found" }, 404);
  }
  return c.body(null, 204);
});
