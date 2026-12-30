import type { AppBindings } from "../types.ts";
import { type EmailMessage, sendEmailBatch } from "./email.ts";
import { notifyUsers } from "./notifications.ts";
import type { PushEnv } from "./push.ts";
import {
  chatReminderText,
  describeFollowUp,
  followUpTimeZone,
  MAX_FOLLOW_UPS,
  nextFollowUp,
} from "./reminder-outcomes.ts";
import { addLocalDays, DEFAULT_TIME_ZONE } from "./timezones.ts";

export const MAX_REMINDERS_PER_USER = 50;
export const MAX_REMINDER_TITLE_LENGTH = 120;
export const MAX_REMINDER_NOTES_LENGTH = 1000;
/** Reminders can be scheduled at most this far ahead. */
export const MAX_REMINDER_LEAD_MS = 366 * 24 * 60 * 60 * 1000;
/** Small allowance for clock skew so "now" from the client is still accepted. */
const PAST_TOLERANCE_MS = 60 * 1000;
/**
 * Reminders handled per cron run; anything left over is picked up a minute later. Kept small
 * because each chat reminder costs a Durable Object call (plus its push) and one invocation has
 * a limited number of subrequests.
 */
export const REMINDER_BATCH_SIZE = 15;

export const REPEAT_VALUES = ["none", "daily", "weekly"] as const;
export type ReminderRepeat = (typeof REPEAT_VALUES)[number];
/** Whether it was sent. */
export type ReminderStatus = "scheduled" | "sent" | "failed";
/** What came of the latest time it was sent (lib/reminder-outcomes.ts). */
export type ReminderOutcome = "waiting" | "done" | "missed";
/** `email`: emailed and pushed (the Automations tab). `chat`: posted into an agent's chat. */
export type ReminderDelivery = "email" | "chat";
/** The notification types a user can pick for a reminder made in the Automations tab. */
export const NOTIFY_VALUES = ["push", "alarm", "email"] as const;
/** `all` (email and push) is what reminders from before the choice existed keep doing. */
export type ReminderNotify = (typeof NOTIFY_VALUES)[number] | "all";

const REPEAT_INTERVAL_DAYS: Record<Exclude<ReminderRepeat, "none">, number> = {
  daily: 1,
  weekly: 7,
};
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReminderRow = {
  id: string;
  title: string;
  notes: string;
  remind_at: string;
  repeat: ReminderRepeat;
  status: ReminderStatus;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
  delivery: ReminderDelivery;
  notify: ReminderNotify;
  /** The session of the phone that has this alarm set, if any. */
  alarm_session_id: string | null;
  conversation_id: string | null;
  agent_user_id: string | null;
  timezone: string;
  outcome: ReminderOutcome | null;
  outcome_at: string | null;
  follow_up_at: string | null;
  follow_ups: number;
  done_count: number;
  missed_count: number;
};

const REMINDER_COLUMN_NAMES = [
  "id",
  "title",
  "notes",
  "remind_at",
  "repeat",
  "status",
  "last_sent_at",
  "created_at",
  "updated_at",
  "delivery",
  "notify",
  "alarm_session_id",
  "conversation_id",
  "agent_user_id",
  "timezone",
  "outcome",
  "outcome_at",
  "follow_up_at",
  "follow_ups",
  "done_count",
  "missed_count",
] as const satisfies readonly (keyof ReminderRow)[];

export const REMINDER_COLUMNS = REMINDER_COLUMN_NAMES.join(", ");
/** The same columns for a query that calls the table `r`. */
export const REMINDER_COLUMNS_R = REMINDER_COLUMN_NAMES.map((name) => `r.${name}`).join(", ");

/**
 * SET clauses for a reminder that gets a new time while `?` holds that time (NULL: unchanged):
 * the old answer no longer applies, but still counts for a repeating reminder.
 */
export function clearOutcomeSql(newTime: string): string {
  const keep = `${newTime} IS NULL`;
  return `done_count = done_count + (NOT ${keep} AND outcome IS 'done'),
            missed_count = missed_count + (NOT ${keep} AND outcome IS 'missed'),
            outcome = CASE WHEN ${keep} THEN outcome END,
            outcome_at = CASE WHEN ${keep} THEN outcome_at END,
            follow_up_at = CASE WHEN ${keep} THEN follow_up_at END,
            follow_ups = CASE WHEN ${keep} THEN follow_ups ELSE 0 END`;
}

export function toReminder(row: ReminderRow) {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    remindAt: row.remind_at,
    repeat: row.repeat,
    status: row.status,
    lastSentAt: row.last_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    delivery: row.delivery,
    notify: row.notify,
    alarmSet: row.alarm_session_id !== null,
    conversationId: row.conversation_id,
    agentUserId: row.agent_user_id,
    timezone: row.timezone,
    outcome: row.outcome,
    outcomeAt: row.outcome_at,
    followUpAt: row.follow_up_at,
    doneCount: row.done_count,
    missedCount: row.missed_count,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type ReminderInput = {
  title?: string;
  notes?: string;
  remindAt?: string;
  repeat?: ReminderRepeat;
  notify?: (typeof NOTIFY_VALUES)[number];
};

export type ReminderInputResult = ({ ok: true } & ReminderInput) | { ok: false; error: string };

/** Validates a create/update body. Fields are optional here; the create route checks required ones. */
export function validateReminderInput(body: unknown, now: Date): ReminderInputResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const record = body as Record<string, unknown>;
  const result: { ok: true } & ReminderInput = { ok: true };

  if (record.title !== undefined) {
    if (typeof record.title !== "string") {
      return { ok: false, error: "Title must be a string" };
    }
    // Single line: the title becomes the email subject.
    const title = record.title.replace(/\s+/g, " ").trim();
    if (title.length === 0) {
      return { ok: false, error: "Title cannot be empty" };
    }
    if (title.length > MAX_REMINDER_TITLE_LENGTH) {
      return { ok: false, error: `Title must be at most ${MAX_REMINDER_TITLE_LENGTH} characters` };
    }
    result.title = title;
  }

  if (record.notes !== undefined) {
    if (typeof record.notes !== "string") {
      return { ok: false, error: "Notes must be a string" };
    }
    const notes = record.notes.trim();
    if (notes.length > MAX_REMINDER_NOTES_LENGTH) {
      return { ok: false, error: `Notes must be at most ${MAX_REMINDER_NOTES_LENGTH} characters` };
    }
    result.notes = notes;
  }

  if (record.remindAt !== undefined) {
    if (typeof record.remindAt !== "string") {
      return { ok: false, error: "remindAt must be an ISO 8601 date string" };
    }
    const time = Date.parse(record.remindAt);
    if (Number.isNaN(time)) {
      return { ok: false, error: "remindAt must be an ISO 8601 date string" };
    }
    if (time < now.getTime() - PAST_TOLERANCE_MS) {
      return { ok: false, error: "remindAt must be in the future" };
    }
    if (time > now.getTime() + MAX_REMINDER_LEAD_MS) {
      return { ok: false, error: "remindAt must be within the next year" };
    }
    result.remindAt = new Date(time).toISOString();
  }

  if (record.repeat !== undefined) {
    if (!REPEAT_VALUES.includes(record.repeat as ReminderRepeat)) {
      return { ok: false, error: `repeat must be one of: ${REPEAT_VALUES.join(", ")}` };
    }
    result.repeat = record.repeat as ReminderRepeat;
  }

  if (record.notify !== undefined) {
    if (!NOTIFY_VALUES.some((value) => value === record.notify)) {
      return { ok: false, error: `notify must be one of: ${NOTIFY_VALUES.join(", ")}` };
    }
    result.notify = record.notify as ReminderInput["notify"];
  }

  return result;
}

export type SetAlarm = { id: string; remindAt: string };

/** Validates `{ alarms: [{ id, remindAt }] }`, the alarms a phone has set. */
export function validateSetAlarms(body: unknown): SetAlarm[] | null {
  const alarms = (body as { alarms?: unknown } | null)?.alarms;
  if (!Array.isArray(alarms) || alarms.length > MAX_REMINDERS_PER_USER) {
    return null;
  }
  const result: SetAlarm[] = [];
  for (const alarm of alarms as ({ id?: unknown; remindAt?: unknown } | null)[]) {
    if (typeof alarm?.id !== "string" || typeof alarm.remindAt !== "string") {
      return null;
    }
    result.push({ id: alarm.id, remindAt: alarm.remindAt });
  }
  return result;
}

/**
 * Records which alarms the phone of this session has set (all of them, every time). Only matches
 * the time the server has too, so an alarm that was moved meanwhile is not taken for set. The
 * conditions keep unchanged rows from being written (D1 write budget).
 */
export async function saveSetAlarms(
  db: D1Database,
  owner: { userId: string; sessionId: string },
  alarms: SetAlarm[]
): Promise<void> {
  const reported = JSON.stringify(alarms);
  const isReported = `EXISTS (
    SELECT 1 FROM json_each(?3) j
     WHERE json_extract(j.value, '$.id') = reminders.id
       AND json_extract(j.value, '$.remindAt') = reminders.remind_at)`;
  await db.batch([
    db
      .prepare(
        `UPDATE reminders SET alarm_session_id = NULL
          WHERE user_id = ?1 AND alarm_session_id = ?2 AND NOT ${isReported}`
      )
      .bind(owner.userId, owner.sessionId, reported),
    db
      .prepare(
        `UPDATE reminders SET alarm_session_id = ?2
          WHERE user_id = ?1 AND notify = 'alarm' AND status = 'scheduled'
            AND alarm_session_id IS NULL AND ${isReported}`
      )
      .bind(owner.userId, owner.sessionId, reported),
  ]);
}

/**
 * The next time a repeating reminder fires after `now`, keeping its wall-clock time in
 * `timeZone` (so a 15:00 daily reminder stays at 15:00 across a DST change; in UTC this is a
 * plain 24 h / 7 day step). Missed occurrences (e.g. after downtime) are skipped rather than
 * sent in a burst. Returns null for one-off reminders.
 */
export function nextOccurrence(
  remindAt: string,
  repeat: ReminderRepeat,
  now: Date,
  timeZone: string = DEFAULT_TIME_ZONE
): string | null {
  if (repeat === "none") {
    return null;
  }
  const stepDays = REPEAT_INTERVAL_DAYS[repeat];
  const start = Date.parse(remindAt);
  // Estimate the number of steps, then correct for DST hours either way.
  let steps = Math.max(1, Math.floor((now.getTime() - start) / (stepDays * DAY_MS)));
  while (steps > 1 && addLocalDays(start, (steps - 1) * stepDays, timeZone) > now.getTime()) {
    steps -= 1;
  }
  let next = addLocalDays(start, steps * stepDays, timeZone);
  while (next <= now.getTime()) {
    steps += 1;
    next = addLocalDays(start, steps * stepDays, timeZone);
  }
  return new Date(next).toISOString();
}

/** How every chat reminder post starts (also used to count them in the admin dashboard). */
export const REMINDER_TEXT_PREFIX = "⏰ Reminder: ";

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const REPEAT_LABEL: Record<ReminderRepeat, string> = {
  none: "",
  daily: "This reminder repeats every day.",
  weekly: "This reminder repeats every week.",
};

export function reminderEmail(input: {
  to: string;
  title: string;
  notes: string;
  repeat: ReminderRepeat;
}): EmailMessage {
  const footer = [
    REPEAT_LABEL[input.repeat],
    "You set this reminder in Siso. Delete it from the Automations tab to stop these emails.",
  ]
    .filter(Boolean)
    .join(" ");

  const notesHtml = input.notes
    ? `<p style="margin:0 0 24px;font-size:15px;line-height:1.5;white-space:pre-wrap;">${escapeHtml(input.notes)}</p>`
    : "";

  return {
    to: input.to,
    subject: `Reminder: ${input.title}`,
    text: [`Reminder: ${input.title}`, input.notes, footer].filter(Boolean).join("\n\n"),
    html: `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f6f6;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111;">
    <table role="presentation" width="100%" style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;">
      <tr><td>
        <p style="margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:1px;color:#666;">Reminder</p>
        <h1 style="margin:0 0 16px;font-size:22px;">${escapeHtml(input.title)}</h1>
        ${notesHtml}
        <p style="margin:0;font-size:13px;line-height:1.5;color:#666;">${escapeHtml(footer)}</p>
      </td></tr>
    </table>
  </body>
</html>`,
  };
}

// ---------------------------------------------------------------------------
// Cron job
// ---------------------------------------------------------------------------

type DueRow = {
  id: string;
  user_id: string;
  title: string;
  notes: string;
  remind_at: string;
  repeat: ReminderRepeat;
  delivery: ReminderDelivery;
  notify: ReminderNotify;
  /** 1 when a phone that is still signed in has this alarm set, so it rings by itself. */
  alarm_set: number;
  conversation_id: string | null;
  agent_user_id: string | null;
  timezone: string;
  owner_timezone: string | null;
  email: string;
  email_verified: number;
};

type ReminderEnv = Pick<
  Cloudflare.Env,
  "DB" | "RESEND_API_KEY" | "EMAIL_FROM" | "COOKIE_SECURE" | "CHAT_ROOMS"
> &
  PushEnv;

export type ReminderRunResult = {
  due: number;
  sent: number;
  failed: number;
  skipped: number;
  /** Devices the push notification reached (Expo accepted or the browser push service took it). */
  pushed: number;
  /** Chat reminders the agent posted into their chat. */
  posted: number;
};

function isEmailed(row: DueRow): boolean {
  return row.delivery === "email" && (row.notify === "email" || row.notify === "all");
}

/** An alarm no phone has set would stay silent, so it is pushed instead. */
function isPushed(row: DueRow): boolean {
  return row.notify === "push" || row.notify === "all" || (row.notify === "alarm" && !row.alarm_set);
}

/** Chat reminders are posted by the agent; emailed ones need a verified address. */
function canDeliver(row: DueRow): boolean {
  if (row.delivery === "chat") {
    return Boolean(row.conversation_id && row.agent_user_id);
  }
  return !isEmailed(row) || Boolean(row.email_verified);
}

/**
 * Delivers every reminder that is due at `now` (up to REMINDER_BATCH_SIZE per run).
 *
 * - Reminders from the Automations tab are added to the owner's notifications, then emailed and/or
 *   pushed as `notify` says. An alarm rings on the phone by itself; it is only pushed when no phone
 *   has it set.
 * - Chat reminders are posted into the agent's chat as the agent; the chat room pushes the
 *   message to the owner like any other chat message, so there is no second notification here.
 *
 * Each reminder is claimed with a conditional UPDATE before anything is sent, so overlapping
 * runs never deliver the same occurrence twice (at-most-once delivery). Accounts whose email is
 * not verified are never emailed.
 */
export async function runDueReminders(env: ReminderEnv, now: Date): Promise<ReminderRunResult> {
  const nowIso = now.toISOString();
  const { results: due } = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.title, r.notes, r.remind_at, r.repeat, r.delivery,
            r.notify, s.id IS NOT NULL AS alarm_set,
            r.conversation_id, r.agent_user_id, r.timezone, u.timezone AS owner_timezone, u.email,
            u.email_verified
       FROM reminders r JOIN users u ON u.id = r.user_id
       LEFT JOIN sessions s ON s.id = r.alarm_session_id AND s.expires_at > ?1
      WHERE r.status = 'scheduled' AND r.remind_at <= ?1
      ORDER BY r.remind_at
      LIMIT ?2`
  )
    .bind(nowIso, REMINDER_BATCH_SIZE)
    .all<DueRow>();

  const result: ReminderRunResult = {
    due: due.length,
    sent: 0,
    failed: 0,
    skipped: 0,
    pushed: 0,
    posted: 0,
  };
  if (due.length === 0) {
    return result;
  }

  // When the agent asks again if the owner does not answer (chat reminders only).
  const plans = due.map((row) => {
    const next = nextOccurrence(row.remind_at, row.repeat, now, row.timezone);
    return {
      next,
      followUpAt: row.delivery === "chat" ? nextFollowUp(now, followUpTimeZone(row), next) : null,
    };
  });

  // Claim: repeating reminders move to their next occurrence, one-off reminders become 'sent'.
  // Either way the owner has now been asked, and an unanswered earlier time counts as missed.
  const claims = await env.DB.batch(
    due.map((row, index) => {
      const { next, followUpAt } = plans[index];
      const deliverable = canDeliver(row);
      const status: ReminderStatus = next ? "scheduled" : deliverable ? "sent" : "failed";
      return env.DB.prepare(
        `UPDATE reminders
            SET remind_at = ?3, status = ?4, last_sent_at = ?5, updated_at = ?6,
                done_count = done_count + (outcome IS 'done'),
                missed_count = missed_count + (outcome IS 'waiting' OR outcome IS 'missed'),
                outcome = CASE WHEN ?5 IS NULL THEN NULL ELSE 'waiting' END, outcome_at = ?5,
                follow_up_at = ?7, follow_ups = 0
          WHERE id = ?1 AND remind_at = ?2 AND status = 'scheduled'`
      ).bind(
        row.id,
        row.remind_at,
        next ?? row.remind_at,
        status,
        deliverable ? nowIso : null,
        nowIso,
        deliverable ? followUpAt : null
      );
    })
  );

  const toNotify: DueRow[] = [];
  const toPost: (DueRow & { followUpAt: string | null })[] = [];
  due.forEach((row, index) => {
    if (claims[index].meta.changes !== 1) {
      return; // Another run claimed it first.
    }
    if (!canDeliver(row)) {
      result.skipped += 1;
    } else if (row.delivery === "chat") {
      toPost.push({ ...row, followUpAt: plans[index].followUpAt });
    } else {
      toNotify.push(row);
    }
  });

  const undelivered: DueRow[] = [];
  if (toPost.length > 0) {
    // The generated binding type does not know the class; AppBindings does (src/types.ts).
    const rooms = env.CHAT_ROOMS as AppBindings["CHAT_ROOMS"];
    const posts = await Promise.allSettled(
      toPost.map((row) =>
        rooms.getByName(row.conversation_id!).postAgentMessage({
          agentUserId: row.agent_user_id!,
          text: chatReminderText({
            title: row.title,
            notes: row.notes,
            nextAsk: row.followUpAt
              ? describeFollowUp(row.followUpAt, now, followUpTimeZone(row))
              : null,
          }),
          reminder: { id: row.id, title: row.title, occurrence: nowIso },
        })
      )
    );
    posts.forEach((post, index) => {
      if (post.status === "fulfilled" && post.value.ok) {
        result.posted += 1;
        return;
      }
      result.failed += 1;
      undelivered.push(toPost[index]);
      console.error(
        JSON.stringify({
          event: "reminder_chat_post_failed",
          reminderId: toPost[index].id,
          message:
            post.status === "rejected"
              ? post.reason instanceof Error
                ? post.reason.message
                : "unknown_error"
              : post.value.ok
                ? "unknown_error"
                : post.value.code,
        })
      );
    });
  }

  const toEmail = toNotify.filter(isEmailed);
  const notEmailed = toNotify.filter((row) => !isEmailed(row));

  if (toNotify.length > 0) {
    // In-app notification + push. Independent of the email: one failing does not stop the other.
    try {
      const { push } = await notifyUsers(
        env,
        toNotify.map((row) => ({
          userId: row.user_id,
          type: "reminder" as const,
          title: row.title,
          body: row.notes || (row.notify === "alarm" ? "Alarm" : "Reminder"),
          url: "/automations",
          push: isPushed(row),
        })),
        now
      );
      result.pushed = push.expo + push.web;
      result.sent += notEmailed.length;
    } catch (error) {
      result.failed += notEmailed.length;
      undelivered.push(...notEmailed);
      console.error(
        JSON.stringify({
          event: "reminder_notification_failed",
          count: toNotify.length,
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  if (toEmail.length > 0) {
    try {
      await sendEmailBatch(
        env,
        toEmail.map((row) =>
          reminderEmail({ to: row.email, title: row.title, notes: row.notes, repeat: row.repeat })
        )
      );
      result.sent += toEmail.length;
    } catch (error) {
      result.failed += toEmail.length;
      undelivered.push(...toEmail);
      console.error(
        JSON.stringify({
          event: "reminder_email_failed",
          count: toEmail.length,
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  // One-off reminders that could not be delivered are marked as failed so the app shows it;
  // repeating ones simply wait for their next occurrence. Nobody saw either, so neither waits for
  // an answer.
  if (undelivered.length > 0) {
    await env.DB.batch(
      undelivered.map((row) =>
        env.DB.prepare(
          `UPDATE reminders
              SET status = CASE WHEN repeat = 'none' THEN 'failed' ELSE status END,
                  last_sent_at = CASE WHEN repeat = 'none' THEN NULL ELSE last_sent_at END,
                  outcome = NULL, outcome_at = NULL, follow_up_at = NULL, updated_at = ?2
            WHERE id = ?1 AND last_sent_at = ?2`
        ).bind(row.id, nowIso)
      )
    );
  }

  return result;
}

/** Follow-ups handled per cron run, on top of the reminders that are due. */
const FOLLOW_UP_BATCH_SIZE = 10;

type FollowUpRow = {
  id: string;
  title: string;
  remind_at: string;
  status: ReminderStatus;
  last_sent_at: string;
  follow_up_at: string;
  follow_ups: number;
  conversation_id: string;
  agent_user_id: string;
  timezone: string;
  owner_timezone: string | null;
};

/**
 * Asks again about chat reminders the owner has not answered. Like `runDueReminders`, each one is
 * claimed first so overlapping runs never ask twice. After MAX_FOLLOW_UPS the reminder counts as
 * missed instead, without another message. Run it after `runDueReminders`, which clears the
 * follow-up of a repeating reminder that has come round again.
 */
export async function runReminderFollowUps(
  env: Pick<ReminderEnv, "DB" | "CHAT_ROOMS">,
  now: Date
): Promise<{ due: number; asked: number; missed: number; failed: number }> {
  const nowIso = now.toISOString();
  const { results: due } = await env.DB.prepare(
    `SELECT r.id, r.title, r.remind_at, r.status, r.last_sent_at, r.follow_up_at, r.follow_ups,
            r.conversation_id, r.agent_user_id, r.timezone, u.timezone AS owner_timezone
       FROM reminders r JOIN users u ON u.id = r.user_id
      WHERE r.follow_up_at IS NOT NULL AND r.follow_up_at <= ?1
        AND r.outcome = 'waiting' AND r.delivery = 'chat'
      ORDER BY r.follow_up_at
      LIMIT ?2`
  )
    .bind(nowIso, FOLLOW_UP_BATCH_SIZE)
    .all<FollowUpRow>();

  const result = { due: due.length, asked: 0, missed: 0, failed: 0 };
  if (due.length === 0) {
    return result;
  }

  const plans = due.map((row) => ({
    giveUp: row.follow_ups >= MAX_FOLLOW_UPS,
    // After the last time it asks, this is when an unanswered reminder becomes missed.
    followUpAt: nextFollowUp(
      now,
      followUpTimeZone(row),
      row.status === "scheduled" ? row.remind_at : null
    ),
  }));
  const claims = await env.DB.batch(
    due.map((row, index) => {
      const { giveUp, followUpAt } = plans[index];
      return env.DB.prepare(
        `UPDATE reminders
            SET outcome = ?3, outcome_at = CASE WHEN ?3 = 'missed' THEN ?4 ELSE outcome_at END,
                follow_up_at = ?5, follow_ups = follow_ups + ?6, updated_at = ?4
          WHERE id = ?1 AND follow_up_at = ?2 AND outcome = 'waiting'`
      ).bind(
        row.id,
        row.follow_up_at,
        giveUp ? "missed" : "waiting",
        nowIso,
        giveUp ? null : followUpAt,
        giveUp ? 0 : 1
      );
    })
  );

  const rooms = env.CHAT_ROOMS as AppBindings["CHAT_ROOMS"];
  await Promise.all(
    due.map(async (row, index) => {
      if (claims[index].meta.changes !== 1) {
        return;
      }
      const { giveUp, followUpAt } = plans[index];
      if (giveUp) {
        result.missed += 1;
        return;
      }
      const isLast = row.follow_ups + 1 >= MAX_FOLLOW_UPS;
      try {
        const post = await rooms.getByName(row.conversation_id).postAgentMessage({
          agentUserId: row.agent_user_id,
          text: chatReminderText({
            title: row.title,
            notes: "",
            followUp: true,
            nextAsk:
              followUpAt && !isLast
                ? describeFollowUp(followUpAt, now, followUpTimeZone(row))
                : null,
          }),
          reminder: { id: row.id, title: row.title, occurrence: row.last_sent_at },
        });
        if (!post.ok) {
          throw new Error(post.code);
        }
        result.asked += 1;
      } catch (error) {
        // It is asked again at the next follow-up.
        result.failed += 1;
        console.error(
          JSON.stringify({
            event: "reminder_follow_up_failed",
            reminderId: row.id,
            message: error instanceof Error ? error.message : "unknown_error",
          })
        );
      }
    })
  );
  return result;
}
