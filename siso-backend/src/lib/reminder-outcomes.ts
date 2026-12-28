/**
 * What came of a reminder after it was sent (docs/automations.md, "Done or not"): the owner says
 * it is done, asks for more time, or never answers and the agent asks again a few times. The same
 * functions serve the 👍 / 👎 reactions, the agent's tools and the Automations tab.
 */
import { REMINDER_COLUMNS, REMINDER_TEXT_PREFIX, type ReminderRow } from "./reminders.ts";
import { DEFAULT_TIME_ZONE, formatLocal, localDayOffset, localParts, zonedTimeToUtc } from "./timezones.ts";

/** The reactions that answer a chat reminder; the agent puts both on it so one tap is enough. */
export const DONE_EMOJI = "👍";
export const NOT_YET_EMOJI = "👎";

/** Times the agent asks again before it gives up and the reminder counts as not done. */
export const MAX_FOLLOW_UPS = 3;
const FOLLOW_UP_DELAY_MS = 60 * 60 * 1000;
/** No follow-up is planned from 22:00 until 07:00 local time; it waits for the morning. */
const QUIET_FROM_HOUR = 22;
const QUIET_UNTIL_HOUR = 7;

/** 👍🏽 answers like 👍. */
export function withoutSkinTone(emoji: string): string {
  return emoji.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
}

/**
 * When to ask again after `now`: an hour later, on a whole minute (when the cron can deliver it),
 * and never at night. `null` when a repeating reminder comes round again by then anyway.
 */
export function nextFollowUp(
  now: Date,
  timeZone: string,
  nextOccurrenceAt: string | null = null
): string | null {
  let at = Math.ceil((now.getTime() + FOLLOW_UP_DELAY_MS) / 60_000) * 60_000;
  const local = localParts(at, timeZone);
  if (local.hour >= QUIET_FROM_HOUR || local.hour < QUIET_UNTIL_HOUR) {
    const day = local.hour >= QUIET_FROM_HOUR ? local.day + 1 : local.day;
    at = zonedTimeToUtc({ ...local, day, hour: QUIET_UNTIL_HOUR, minute: 0 }, timeZone);
  }
  return nextOccurrenceAt !== null && at >= Date.parse(nextOccurrenceAt)
    ? null
    : new Date(at).toISOString();
}

/** "at 15:00", "tomorrow at 07:00", or the full date when it is further away. */
export function describeFollowUp(followUpAt: string, now: Date, timeZone: string): string {
  const at = Date.parse(followUpAt);
  const { hour, minute } = localParts(at, timeZone);
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  switch (localDayOffset(at, now.getTime(), timeZone)) {
    case 0:
      return `at ${time}`;
    case 1:
      return `tomorrow at ${time}`;
    default:
      return `on ${formatLocal(at, timeZone)}`;
  }
}

/** The chat message for a reminder that is due, or (`followUp`) that is still unanswered. */
export function chatReminderText(input: {
  title: string;
  notes: string;
  followUp?: boolean;
  /** "at 15:00", or null when this is the last time the agent asks. */
  nextAsk: string | null;
}): string {
  const hint = `Tap ${DONE_EMOJI} when it's done, or ${NOT_YET_EMOJI} if not yet.`;
  if (input.followUp) {
    const next = input.nextAsk
      ? `I'll ask again ${input.nextAsk}.`
      : "This is the last time I'll ask.";
    return `${REMINDER_TEXT_PREFIX}${input.title}\n\nStill to do? ${hint} ${next}`;
  }
  const next = input.nextAsk ? ` If I don't hear from you, I'll ask again ${input.nextAsk}.` : "";
  return [`${REMINDER_TEXT_PREFIX}${input.title}`, input.notes, `${hint}${next}`]
    .filter(Boolean)
    .join("\n\n");
}

type Target = {
  id: string;
  userId: string;
  /**
   * `last_sent_at` of the time being answered. When given, an answer to an older time of a
   * repeating reminder changes nothing.
   */
  occurrence?: string;
};

type OutcomeRow = ReminderRow & { owner_timezone: string | null };

/**
 * The reminder, if this answer is about its latest time. A one-off that has not been sent yet can
 * be answered too (the owner did it early); a repeating one only once it has been sent.
 */
async function findAnswerable(db: D1Database, target: Target): Promise<OutcomeRow | null> {
  const row = await db
    .prepare(
      `SELECT ${REMINDER_COLUMNS},
              (SELECT timezone FROM users WHERE id = reminders.user_id) AS owner_timezone
         FROM reminders WHERE id = ?1 AND user_id = ?2`
    )
    .bind(target.id, target.userId)
    .first<OutcomeRow>();
  if (!row || (target.occurrence !== undefined && row.last_sent_at !== target.occurrence)) {
    return null;
  }
  return row.outcome !== null || row.repeat === "none" ? row : null;
}

/** The time zone follow-ups are planned and described in. */
export function followUpTimeZone(row: { timezone: string; owner_timezone: string | null }): string {
  return row.owner_timezone ?? row.timezone ?? DEFAULT_TIME_ZONE;
}

/** Marks the latest time as done and stops the follow-ups. Null when there is nothing to mark. */
export async function markReminderDone(
  db: D1Database,
  target: Target,
  now: Date
): Promise<ReminderRow | null> {
  const row = await findAnswerable(db, target);
  if (!row) {
    return null;
  }
  return db
    .prepare(
      `UPDATE reminders
          SET outcome = 'done', outcome_at = ?4, follow_up_at = NULL, follow_ups = 0,
              status = CASE WHEN repeat = 'none' THEN 'sent' ELSE status END, updated_at = ?4
        WHERE id = ?1 AND user_id = ?2 AND last_sent_at IS ?3
        RETURNING ${REMINDER_COLUMNS}`
    )
    .bind(row.id, target.userId, row.last_sent_at, now.toISOString())
    .first<ReminderRow>();
}

/**
 * Marks the latest time as not done yet and plans the next follow-up: at `until`, or in an hour.
 * Only chat reminders are followed up; an email one just waits for the owner.
 */
export async function keepReminderWaiting(
  db: D1Database,
  target: Target & { until?: string },
  now: Date
): Promise<{ row: ReminderRow; timeZone: string } | null> {
  const row = await findAnswerable(db, target);
  if (!row || row.outcome === null) {
    return null;
  }
  const timeZone = followUpTimeZone(row);
  const followUpAt =
    row.delivery === "chat"
      ? (target.until ??
        nextFollowUp(now, timeZone, row.status === "scheduled" ? row.remind_at : null))
      : null;
  const updated = await db
    .prepare(
      `UPDATE reminders
          SET outcome = 'waiting', outcome_at = ?4, follow_up_at = ?5, follow_ups = 0,
              last_sent_at = COALESCE(last_sent_at, ?4), updated_at = ?4
        WHERE id = ?1 AND user_id = ?2 AND last_sent_at IS ?3
        RETURNING ${REMINDER_COLUMNS}`
    )
    .bind(row.id, target.userId, row.last_sent_at, now.toISOString(), followUpAt)
    .first<ReminderRow>();
  return updated ? { row: updated, timeZone } : null;
}
