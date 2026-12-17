import { type EmailMessage, sendEmailBatch } from "./email.ts";
import { notifyUsers } from "./notifications.ts";
import type { PushEnv } from "./push.ts";

export const MAX_REMINDERS_PER_USER = 50;
export const MAX_REMINDER_TITLE_LENGTH = 120;
export const MAX_REMINDER_NOTES_LENGTH = 1000;
/** Reminders can be scheduled at most this far ahead. */
export const MAX_REMINDER_LEAD_MS = 366 * 24 * 60 * 60 * 1000;
/** Small allowance for clock skew so "now" from the client is still accepted. */
const PAST_TOLERANCE_MS = 60 * 1000;
/** Reminders handled per cron run; anything left over is picked up a minute later. */
export const REMINDER_BATCH_SIZE = 50;

export const REPEAT_VALUES = ["none", "daily", "weekly"] as const;
export type ReminderRepeat = (typeof REPEAT_VALUES)[number];
export type ReminderStatus = "scheduled" | "sent" | "failed";

const REPEAT_INTERVAL_MS: Record<Exclude<ReminderRepeat, "none">, number> = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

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
};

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

  return result;
}

/**
 * The next time a repeating reminder fires after `now`, keeping its time of day in UTC.
 * Missed occurrences (e.g. after downtime) are skipped rather than sent in a burst.
 * Returns null for one-off reminders.
 */
export function nextOccurrence(remindAt: string, repeat: ReminderRepeat, now: Date): string | null {
  if (repeat === "none") {
    return null;
  }
  const interval = REPEAT_INTERVAL_MS[repeat];
  const start = Date.parse(remindAt);
  const steps = Math.max(1, Math.floor((now.getTime() - start) / interval) + 1);
  return new Date(start + steps * interval).toISOString();
}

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
  email: string;
  email_verified: number;
};

type ReminderEnv = Pick<Cloudflare.Env, "DB" | "RESEND_API_KEY" | "EMAIL_FROM" | "COOKIE_SECURE"> &
  PushEnv;

export type ReminderRunResult = {
  due: number;
  sent: number;
  failed: number;
  skipped: number;
  /** Devices the push notification reached (Expo accepted or the browser push service took it). */
  pushed: number;
};

/**
 * Emails every reminder that is due at `now` (up to REMINDER_BATCH_SIZE per run), and adds it to
 * the owner's notifications with a push to their devices.
 *
 * Each reminder is claimed with a conditional UPDATE before anything is sent, so overlapping
 * runs never email the same occurrence twice (at-most-once delivery). Accounts whose email is
 * not verified are never emailed.
 */
export async function runDueReminders(env: ReminderEnv, now: Date): Promise<ReminderRunResult> {
  const nowIso = now.toISOString();
  const { results: due } = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.title, r.notes, r.remind_at, r.repeat, u.email, u.email_verified
       FROM reminders r JOIN users u ON u.id = r.user_id
      WHERE r.status = 'scheduled' AND r.remind_at <= ?1
      ORDER BY r.remind_at
      LIMIT ?2`
  )
    .bind(nowIso, REMINDER_BATCH_SIZE)
    .all<DueRow>();

  const result: ReminderRunResult = { due: due.length, sent: 0, failed: 0, skipped: 0, pushed: 0 };
  if (due.length === 0) {
    return result;
  }

  // Claim: repeating reminders move to their next occurrence, one-off reminders become 'sent'.
  const claims = await env.DB.batch(
    due.map((row) => {
      const next = nextOccurrence(row.remind_at, row.repeat, now);
      const status: ReminderStatus = next ? "scheduled" : row.email_verified ? "sent" : "failed";
      return env.DB.prepare(
        `UPDATE reminders
            SET remind_at = ?3, status = ?4, last_sent_at = ?5, updated_at = ?6
          WHERE id = ?1 AND remind_at = ?2 AND status = 'scheduled'`
      ).bind(
        row.id,
        row.remind_at,
        next ?? row.remind_at,
        status,
        row.email_verified ? nowIso : null,
        nowIso
      );
    })
  );

  const toSend: DueRow[] = [];
  due.forEach((row, index) => {
    if (claims[index].meta.changes !== 1) {
      return; // Another run claimed it first.
    }
    if (row.email_verified) {
      toSend.push(row);
    } else {
      result.skipped += 1;
    }
  });

  if (toSend.length === 0) {
    return result;
  }

  // In-app notification + push. Independent of the email: one failing does not stop the other.
  try {
    const { push } = await notifyUsers(
      env,
      toSend.map((row) => ({
        userId: row.user_id,
        type: "reminder" as const,
        title: row.title,
        body: row.notes || "Reminder",
        url: "/automations",
      })),
      now
    );
    result.pushed = push.expo + push.web;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "reminder_notification_failed",
        count: toSend.length,
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
  }

  try {
    await sendEmailBatch(
      env,
      toSend.map((row) =>
        reminderEmail({ to: row.email, title: row.title, notes: row.notes, repeat: row.repeat })
      )
    );
    result.sent = toSend.length;
  } catch (error) {
    result.failed = toSend.length;
    console.error(
      JSON.stringify({
        event: "reminder_email_failed",
        count: toSend.length,
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
    // One-off reminders that could not be delivered are marked as failed so the app shows it.
    const oneOff = toSend.filter((row) => row.repeat === "none");
    if (oneOff.length > 0) {
      await env.DB.batch(
        oneOff.map((row) =>
          env.DB.prepare(
            "UPDATE reminders SET status = 'failed', last_sent_at = NULL, updated_at = ?2 WHERE id = ?1"
          ).bind(row.id, nowIso)
        )
      );
    }
  }

  return result;
}
