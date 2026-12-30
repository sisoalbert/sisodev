import { Hono } from "hono";
import { keepReminderWaiting, markReminderDone } from "../lib/reminder-outcomes.ts";
import {
  clearOutcomeSql,
  MAX_REMINDERS_PER_USER,
  REMINDER_COLUMNS,
  REMINDER_COLUMNS_R,
  type ReminderRow,
  saveSetAlarms,
  toReminder,
  validateReminderInput,
  validateSetAlarms,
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

  // A repeating alarm rings at the same time on the owner's clock, so it follows their time zone.
  const owner =
    validated.notify === "alarm"
      ? await c.env.DB.prepare("SELECT timezone FROM users WHERE id = ?1")
          .bind(user.id)
          .first<{ timezone: string | null }>()
      : null;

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
    // Apps from before notification types existed send none, and expect both.
    notify: validated.notify ?? "all",
    alarm_session_id: null,
    conversation_id: null,
    agent_user_id: null,
    timezone: owner?.timezone ?? "UTC",
    outcome: null,
    outcome_at: null,
    follow_up_at: null,
    follow_ups: 0,
    done_count: 0,
    missed_count: 0,
  };

  await c.env.DB.prepare(
    `INSERT INTO reminders (id, user_id, title, notes, remind_at, repeat, status, notify, timezone,
                            created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', ?7, ?8, ?9, ?9)`
  )
    .bind(
      row.id,
      user.id,
      row.title,
      row.notes,
      row.remind_at,
      row.repeat,
      row.notify,
      row.timezone,
      nowIso
    )
    .run();

  return c.json({ reminder: toReminder(row) }, 201);
});

/**
 * The app reports every alarm this phone has set in its system. Alarms no phone has set are
 * pushed by the cron instead of staying silent.
 */
remindersRoutes.put("/alarms", requireCsrfForCookieAuth, async (c) => {
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const alarms = validateSetAlarms(parsed.data);
  if (!alarms) {
    return c.json({ error: "alarms must be a list of { id, remindAt }" }, 400);
  }
  await saveSetAlarms(
    c.env.DB,
    { userId: c.get("user").id, sessionId: c.get("session").id },
    alarms
  );
  return c.body(null, 204);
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
  const { title, notes, remindAt, repeat, notify } = validated;
  if ([title, notes, remindAt, repeat, notify].every((value) => value === undefined)) {
    return c.json({ error: "Provide title, notes, remindAt, repeat or notify to update" }, 400);
  }
  if (notify !== undefined) {
    const current = await c.env.DB.prepare(
      "SELECT delivery FROM reminders WHERE id = ?1 AND user_id = ?2"
    )
      .bind(c.req.param("id"), user.id)
      .first<{ delivery: string }>();
    if (current?.delivery === "chat") {
      return c.json({ error: "Your agent posts this reminder in its chat" }, 409);
    }
  }
  // The phone has to set a changed alarm again before it counts as set.
  const changesAlarm = [title, remindAt, repeat, notify].some((value) => value !== undefined);

  const row = await c.env.DB.prepare(
    `UPDATE reminders
        SET title = COALESCE(?3, title),
            notes = COALESCE(?4, notes),
            remind_at = COALESCE(?5, remind_at),
            repeat = COALESCE(?6, repeat),
            status = CASE WHEN ?5 IS NULL THEN status ELSE 'scheduled' END,
            ${clearOutcomeSql("?5")},
            notify = COALESCE(?8, notify),
            alarm_session_id = CASE WHEN ?9 THEN NULL ELSE alarm_session_id END,
            timezone = CASE
              WHEN ?8 = 'alarm' OR (?8 IS NULL AND notify = 'alarm' AND ?5 IS NOT NULL)
              THEN COALESCE((SELECT u.timezone FROM users u WHERE u.id = ?2), timezone)
              ELSE timezone END,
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
      now.toISOString(),
      notify ?? null,
      changesAlarm ? 1 : 0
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
