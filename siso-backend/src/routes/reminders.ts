import { Hono } from "hono";
import { keepReminderWaiting, markReminderDone } from "../lib/reminder-outcomes.ts";
import {
  clearOutcomeSql,
  MAX_REMINDERS_PER_USER,
  REMINDER_COLUMNS,
  REMINDER_COLUMNS_R,
  type ReminderRow,
  toReminder,
  validateReminderInput,
} from "../lib/reminders.ts";
import { type AgentColor, readBoundedJson } from "../lib/validation.ts";
import { requireAuth } from "../middleware/auth.ts";
import { noStoreMiddleware, requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

const COLUMNS = REMINDER_COLUMNS;

type ReminderListRow = ReminderRow & {
  agent_name: string | null;
  agent_color: string | null;
  agent_eyes: number | null;
};

export const remindersRoutes = new Hono<AppEnv>();

remindersRoutes.use("*", noStoreMiddleware);
remindersRoutes.use("*", requireAuth);

// Upcoming reminders first (soonest at the top), then finished ones (most recent first).
// Chat reminders carry the agent that posts them, so the app can draw its frog.
remindersRoutes.get("/", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT ${REMINDER_COLUMNS_R}, a.name AS agent_name, a.color AS agent_color, a.eyes AS agent_eyes
       FROM reminders r LEFT JOIN agents a ON a.user_id = r.agent_user_id
      WHERE r.user_id = ?1
      ORDER BY r.status = 'scheduled' DESC,
               CASE WHEN r.status = 'scheduled' THEN r.remind_at END ASC,
               r.remind_at DESC
      LIMIT ?2`
  )
    .bind(user.id, MAX_REMINDERS_PER_USER)
    .all<ReminderListRow>();

  return c.json(
    {
      reminders: results.map((row) => ({
        ...toReminder(row),
        agent:
          row.agent_name !== null
            ? {
                name: row.agent_name,
                color: row.agent_color as AgentColor,
                eyes: row.agent_eyes ?? 0,
              }
            : null,
      })),
    },
    200
  );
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
    delivery: "email",
    conversation_id: null,
    agent_user_id: null,
    timezone: "UTC",
    outcome: null,
    outcome_at: null,
    follow_up_at: null,
    follow_ups: 0,
    done_count: 0,
    missed_count: 0,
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
            ${clearOutcomeSql("?5")},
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

/**
 * `{ done: true }` marks the latest time the reminder was sent as done (or a one-off that is still
 * to come); `{ done: false }` opens it again, and the agent of a chat reminder asks once more.
 */
remindersRoutes.put("/:id/outcome", requireCsrfForCookieAuth, async (c) => {
  const user = c.get("user");
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const done = (parsed.data as { done?: unknown } | null)?.done;
  if (typeof done !== "boolean") {
    return c.json({ error: "done must be a boolean" }, 400);
  }

  const id = c.req.param("id");
  const exists = await c.env.DB.prepare("SELECT 1 FROM reminders WHERE id = ?1 AND user_id = ?2")
    .bind(id, user.id)
    .first();
  if (!exists) {
    return c.json({ error: "Reminder not found" }, 404);
  }
  const now = new Date();
  const target = { id, userId: user.id };
  const row = done
    ? await markReminderDone(c.env.DB, target, now)
    : ((await keepReminderWaiting(c.env.DB, target, now))?.row ?? null);
  if (!row) {
    return c.json({ error: "This reminder has not been sent yet" }, 409);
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
