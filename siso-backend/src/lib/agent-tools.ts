/**
 * Tools an AI agent can call while it replies (docs/agents.md), and the bounded loop that runs
 * them. The model only chooses a tool and its arguments: who the reminder belongs to, which chat
 * it posts into and which agent posts it always come from the room, never from the model. Times
 * are given as the owner's local wall-clock time and converted on the server.
 */
import { addMemoryFact, changeAgentMemory, removeMemoryFact } from "./agent-memory.ts";
import type { AgentModelCall } from "./agent-costs.ts";
import type { AgentMcpToolset } from "./agent-mcp.ts";
import {
  type AgentNoteRow,
  createAgentNote,
  deleteAgentNote,
  readAgentNote,
  updateAgentNote,
} from "./agent-notes.ts";
import { type AgentTraceStep, cutText, traceToolCall } from "./agent-trace.ts";
import type { MessageLink } from "./chats.ts";
import {
  type AgentChatTurn,
  type AgentToolCall,
  type AgentToolMessage,
  type AgentToolSpec,
  agentCompletionWithOpenRouter,
} from "./openrouter.ts";
import {
  describeFollowUp,
  keepReminderWaiting,
  markReminderDone,
} from "./reminder-outcomes.ts";
import {
  clearOutcomeSql,
  MAX_REMINDERS_PER_USER,
  REMINDER_COLUMNS,
  type ReminderRepeat,
  type ReminderRow,
  REPEAT_VALUES,
  validateReminderInput,
} from "./reminders.ts";
import {
  formatLocal,
  formatLocalRelative,
  localDayOffset,
  localParts,
  zonedTimeToUtc,
} from "./timezones.ts";

/**
 * Most model calls for one reply: each one after the first sees the previous tool results. The last
 * one may not call tools, so it always answers with every result in view.
 */
export const MAX_MODEL_CALLS = 3;
/** The same for an agent with connected MCP tools: looking something up often takes a few steps. */
export const MAX_MODEL_CALLS_WITH_MCP = 5;
/** Tool calls run from one model response; the model is told that extra ones were not run. */
const MAX_TOOL_CALLS_PER_RESPONSE = 5;
/** Reminders listed in the system prompt (the list tool returns all of them). */
export const PROMPT_REMINDER_LIMIT = 10;
const MAX_IN_MINUTES = 366 * 24 * 60;

export type AgentToolContext = {
  db: D1Database;
  ownerId: string;
  agentUserId: string;
  conversationId: string;
  timeZone: string;
  now: Date;
  /** Notes and reminders saved so far in this turn, by id, filled in by the tools. */
  links?: Map<string, MessageLink>;
  /** Outside tools the owner connected to this agent (lib/agent-mcp.ts). */
  mcp?: AgentMcpToolset | null;
};

const REMINDER_TIME_PROPERTIES = {
  time: {
    type: "string",
    description:
      "Local time of day in the owner's time zone, 24-hour HH:MM (e.g. 15:00). Required unless in_minutes is given.",
  },
  date: {
    type: "string",
    description:
      "Day of the first (or only) reminder. Pass the owner's own word when they used one: today, tomorrow or a weekday name (e.g. friday, the next one coming up). Otherwise YYYY-MM-DD, read from the calendar in the prompt. Always pass today when they said today. Omit when they named no day: a new reminder then uses the next time the clock shows `time`, and an update keeps its day.",
  },
  in_minutes: {
    type: "integer",
    description: "Instead of time/date: fire this many minutes from now (for 'in 20 minutes').",
  },
  repeat: {
    type: "string",
    enum: [...REPEAT_VALUES],
    description: "none (once), daily, or weekly (same weekday as the first reminder).",
  },
} as const;

export const AGENT_TOOLS: AgentToolSpec[] = [
  {
    type: "function",
    function: {
      name: "create_reminder",
      description:
        "Schedule a reminder that you will post into this chat at the given local time. Use it when the owner asks to be reminded of something.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "What to remind about, short (max 120 characters)." },
          notes: { type: "string", description: "Optional extra detail." },
          ...REMINDER_TIME_PROPERTIES,
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_reminders",
      description:
        "List your reminders in this chat with their ids: the ones waiting for an answer, the upcoming ones and the ones that were not done.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "update_reminder",
      description:
        "Change a reminder from this chat: its title, notes, time or repeat. Give only what changes. To ask again later about one you already sent, use snooze_reminder instead.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "The reminder id." },
          title: { type: "string" },
          notes: { type: "string" },
          ...REMINDER_TIME_PROPERTIES,
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancel_reminder",
      description: "Cancel (delete) a reminder from this chat.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The reminder id." } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "complete_reminder",
      description:
        "Mark a reminder as done, when the owner says they did it. You stop asking about it; a repeating one still comes round again.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The reminder id." } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "snooze_reminder",
      description:
        "Ask again later about a reminder you already sent that is not done yet, e.g. 'give me 20 minutes'. Its normal schedule does not change. Without a time you ask again in an hour.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "The reminder id." },
          time: REMINDER_TIME_PROPERTIES.time,
          date: REMINDER_TIME_PROPERTIES.date,
          in_minutes: REMINDER_TIME_PROPERTIES.in_minutes,
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_memory",
      description:
        "Save one durable fact about your owner to your memory: a lasting preference, a fact about their life, or an ongoing goal (e.g. 'Is reading Dune', 'Lives in Cape Town'). Not small talk, one-off details or anything already in memory.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "The fact, as one short sentence." },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remove_memory",
      description:
        "Forget one fact from your memory, by its id in the memory list. Use it when the owner says a fact is wrong or out of date, or asks you to forget it.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The memory id, e.g. k3f9a2." } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_note",
      description:
        "Write a new note of your own, which your owner can read in the app's Notes tab. For longer things worth keeping: a list, plan, draft or summary.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short title (max 120 characters)." },
          content: {
            type: "string",
            description:
              "The note in Markdown, without the title. Under about 4000 characters; add more with update_note.",
          },
        },
        required: ["title", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_note",
      description: "Read one of your notes: its full text and its revision.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The note id." } },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_note",
      description:
        "Change one of your notes. Give a new title, or one kind of text change, or both: append to add to the end, find with replace to change one passage, or content with revision to rewrite it all.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "The note id." },
          title: { type: "string", description: "A new title." },
          append: { type: "string", description: "Markdown to add on a new line at the end." },
          find: {
            type: "string",
            description: "Text to change, copied exactly from read_note. It must appear only once.",
          },
          replace: {
            type: "string",
            description: "What to put in place of find. An empty string removes it.",
          },
          content: {
            type: "string",
            description: "The whole new text, replacing everything. Use read_note first.",
          },
          revision: {
            type: "integer",
            description: "The revision read_note returned. Required with content.",
          },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_note",
      description: "Delete one of your notes for good. Only when your owner clearly asks for it.",
      parameters: {
        type: "object",
        properties: { id: { type: "string", description: "The note id." } },
        required: ["id"],
      },
    },
  },
];

type ToolError = {
  ok: false;
  error: string;
  /** Times that would work, ready to offer to the owner. */
  suggestions?: string[];
  /** What the model should do next; never shown to the owner. */
  next_step?: string;
};

type ToolResult = { ok: true; message: string; [key: string]: unknown } | ToolError;

type ReminderSummary = {
  id: string;
  title: string;
  notes: string;
  when: string;
  repeat: ReminderRepeat;
  /** Set once it has been sent: whether the owner did it. */
  outcome?: string;
};

function summarise(
  row: Pick<ReminderRow, "id" | "title" | "notes" | "remind_at" | "repeat"> &
    Partial<Pick<ReminderRow, "outcome">>,
  timeZone: string,
  now: Date
): ReminderSummary {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    when: formatLocalRelative(Date.parse(row.remind_at), now.getTime(), timeZone),
    repeat: row.repeat,
    ...(row.outcome ? { outcome: OUTCOME_LABEL[row.outcome] } : {}),
  };
}

const OUTCOME_LABEL = {
  waiting: "sent, waiting for an answer",
  done: "done",
  missed: "not done",
} as const;

function describeSchedule(
  remindAt: string,
  repeat: ReminderRepeat,
  timeZone: string,
  now: Date
): string {
  const when = formatLocalRelative(Date.parse(remindAt), now.getTime(), timeZone);
  switch (repeat) {
    case "daily":
      return `every day, starting ${when} (${timeZone})`;
    case "weekly":
      return `every week, starting ${when} (${timeZone})`;
    default:
      return `${when} (${timeZone})`;
  }
}

const TIME_REGEX = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
/** Days from today for the words the model may pass as `date`. */
const DAY_WORDS: Record<string, number> = { yesterday: -1, today: 0, tomorrow: 1 };
/** A time this recent still counts as now (the same minute the owner asked in). */
const PAST_TOLERANCE_MS = 60_000;

/** Refuses a time that has passed, with times that would work so the agent can suggest them. */
function pastTimeError(at: number, ctx: AgentToolContext): ToolError {
  const nowMs = ctx.now.getTime();
  const today = localParts(nowMs, ctx.timeZone);
  const { hour, minute } = localParts(at, ctx.timeZone);
  const candidates = [zonedTimeToUtc({ ...today, hour, minute }, ctx.timeZone)];
  if (hour < 12) {
    // "10" may have meant 10 in the evening.
    candidates.push(zonedTimeToUtc({ ...today, hour: hour + 12, minute }, ctx.timeZone));
  }
  // The first half hour at least 30 minutes from now.
  candidates.push(Math.ceil((nowMs + 30 * 60_000) / (30 * 60_000)) * 30 * 60_000);
  const laterToday = candidates.filter(
    (option) => option > nowMs && localDayOffset(option, nowMs, ctx.timeZone) === 0
  );
  const tomorrow = zonedTimeToUtc({ ...today, day: today.day + 1, hour, minute }, ctx.timeZone);
  const options = [...new Set([...laterToday.slice(0, 2), tomorrow])];

  const wasToday = localDayOffset(at, nowMs, ctx.timeZone) === 0;
  return {
    ok: false,
    error: `${formatLocal(at, ctx.timeZone)} has already passed. It is now ${formatLocal(nowMs, ctx.timeZone)}.`,
    suggestions: options.map((option) => formatLocalRelative(option, nowMs, ctx.timeZone)),
    next_step: wasToday
      ? "Nothing was changed. Tell your owner that time has passed today and offer the suggestions."
      : "Nothing was changed. Reminders are always in the future, so never ask about yesterday. If your owner said today, call the tool again with date today; if they named no day, call it again without a date.",
  };
}

/**
 * Turns the model's time arguments into a UTC ISO string. `existing` is the reminder being
 * updated: "move it to Friday" keeps its time of day and "make it 16:00" keeps its day.
 */
function resolveTime(
  args: Record<string, unknown>,
  ctx: AgentToolContext,
  existing?: Pick<ReminderRow, "remind_at" | "repeat">
): { ok: true; remindAt: string | undefined } | ToolError {
  const nowMs = ctx.now.getTime();
  if (args.in_minutes !== undefined && args.in_minutes !== null) {
    const minutes = Number(args.in_minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_IN_MINUTES) {
      return { ok: false, error: "in_minutes must be a whole number of minutes, at least 1" };
    }
    // Rounded up to the next whole minute, which is when the minute cron can deliver it.
    const at = Math.ceil((nowMs + minutes * 60_000) / 60_000) * 60_000;
    return { ok: true, remindAt: new Date(at).toISOString() };
  }

  const hasTime = typeof args.time === "string" && args.time !== "";
  const hasDate = typeof args.date === "string" && args.date !== "";
  if (!hasTime && !hasDate) {
    return { ok: true, remindAt: undefined };
  }

  const base = existing ? localParts(Date.parse(existing.remind_at), ctx.timeZone) : null;
  let hour: number;
  let minute: number;
  if (hasTime) {
    const match = TIME_REGEX.exec((args.time as string).trim());
    if (!match) {
      return { ok: false, error: "time must be 24-hour HH:MM, e.g. 15:00" };
    }
    hour = Number(match[1]);
    minute = Number(match[2]);
  } else if (base) {
    hour = base.hour;
    minute = base.minute;
  } else {
    return { ok: false, error: "time is required, as 24-hour HH:MM" };
  }

  const today = localParts(nowMs, ctx.timeZone);
  if (hasDate) {
    const word = (args.date as string).trim().toLowerCase();
    if (Object.hasOwn(DAY_WORDS, word)) {
      const day = today.day + DAY_WORDS[word];
      const at = zonedTimeToUtc({ ...today, day, hour, minute }, ctx.timeZone);
      return at < nowMs - PAST_TOLERANCE_MS
        ? pastTimeError(at, ctx)
        : { ok: true, remindAt: new Date(at).toISOString() };
    }
    const weekday = WEEKDAYS.indexOf(word);
    if (weekday !== -1) {
      const todayWeekday = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
      const day = today.day + ((weekday - todayWeekday + 7) % 7);
      let at = zonedTimeToUtc({ ...today, day, hour, minute }, ctx.timeZone);
      if (at <= nowMs) {
        // Today is that weekday and the time has passed: next week's.
        at = zonedTimeToUtc({ ...today, day: day + 7, hour, minute }, ctx.timeZone);
      }
      return { ok: true, remindAt: new Date(at).toISOString() };
    }
    const match = DATE_REGEX.exec(word);
    if (!match) {
      return { ok: false, error: "date must be today, tomorrow, a weekday name or YYYY-MM-DD" };
    }
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const at = zonedTimeToUtc({ year, month, day, hour, minute }, ctx.timeZone);
    const check = localParts(at, ctx.timeZone);
    if (check.month !== month || check.day !== day) {
      return { ok: false, error: "date is not a real calendar date" };
    }
    if (at < nowMs - PAST_TOLERANCE_MS) {
      return pastTimeError(at, ctx);
    }
    return { ok: true, remindAt: new Date(at).toISOString() };
  }

  // Time only on an existing reminder keeps its day. A daily one has no day to keep.
  if (existing && base && existing.repeat !== "daily") {
    let at = zonedTimeToUtc({ ...base, hour, minute }, ctx.timeZone);
    if (at <= nowMs && existing.repeat === "weekly") {
      at = zonedTimeToUtc({ ...base, day: base.day + 7, hour, minute }, ctx.timeZone);
    }
    return at < nowMs - PAST_TOLERANCE_MS
      ? pastTimeError(at, ctx)
      : { ok: true, remindAt: new Date(at).toISOString() };
  }

  // Time only: the next time the clock shows it (today, or tomorrow when it has passed).
  let at = zonedTimeToUtc({ ...today, hour, minute }, ctx.timeZone);
  if (at <= nowMs) {
    at = zonedTimeToUtc({ ...today, day: today.day + 1, hour, minute }, ctx.timeZone);
  }
  return { ok: true, remindAt: new Date(at).toISOString() };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

async function findOwnReminder(ctx: AgentToolContext, id: unknown): Promise<ReminderRow | null> {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) {
    return null;
  }
  return ctx.db
    .prepare(
      `SELECT ${REMINDER_COLUMNS} FROM reminders
        WHERE id = ?1 AND user_id = ?2 AND agent_user_id = ?3 AND delivery = 'chat'`
    )
    .bind(id, ctx.ownerId, ctx.agentUserId)
    .first<ReminderRow>();
}

/** This agent's reminders that still matter: waiting for an answer, then upcoming, then missed. */
export async function listAgentReminders(
  ctx: Pick<AgentToolContext, "db" | "ownerId" | "agentUserId">,
  limit = MAX_REMINDERS_PER_USER
): Promise<ReminderRow[]> {
  const { results } = await ctx.db
    .prepare(
      `SELECT ${REMINDER_COLUMNS} FROM reminders
        WHERE user_id = ?1 AND agent_user_id = ?2 AND delivery = 'chat'
          AND (status = 'scheduled' OR outcome IN ('waiting', 'missed'))
        ORDER BY outcome IS 'waiting' DESC, status = 'scheduled' DESC, remind_at
        LIMIT ?3`
    )
    .bind(ctx.ownerId, ctx.agentUserId, limit)
    .all<ReminderRow>();
  return results;
}

function linkReminder(ctx: AgentToolContext, row: Pick<ReminderRow, "id" | "title">): void {
  ctx.links?.set(row.id, { type: "reminder", id: row.id, title: row.title });
}

async function createReminderTool(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<ToolResult> {
  const time = resolveTime(args, ctx);
  if (!time.ok) {
    return time;
  }
  if (!time.remindAt) {
    return { ok: false, error: "Give a time (HH:MM, optionally with a date) or in_minutes" };
  }
  const validated = validateReminderInput(
    {
      title: stringArg(args, "title") ?? "",
      notes: stringArg(args, "notes"),
      remindAt: time.remindAt,
      repeat: args.repeat ?? "none",
    },
    ctx.now
  );
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const count = await ctx.db
    .prepare("SELECT COUNT(*) AS count FROM reminders WHERE user_id = ?1")
    .bind(ctx.ownerId)
    .first<{ count: number }>();
  if ((count?.count ?? 0) >= MAX_REMINDERS_PER_USER) {
    return {
      ok: false,
      error: `The owner already has ${MAX_REMINDERS_PER_USER} reminders, the most allowed. Ask them to cancel some first.`,
    };
  }

  const nowIso = ctx.now.toISOString();
  const row = {
    id: crypto.randomUUID(),
    title: validated.title!,
    notes: validated.notes ?? "",
    remind_at: validated.remindAt!,
    repeat: validated.repeat ?? "none",
  };
  await ctx.db
    .prepare(
      `INSERT INTO reminders
         (id, user_id, title, notes, remind_at, repeat, status, created_at, updated_at,
          delivery, conversation_id, agent_user_id, timezone)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'scheduled', ?7, ?7, 'chat', ?8, ?9, ?10)`
    )
    .bind(
      row.id,
      ctx.ownerId,
      row.title,
      row.notes,
      row.remind_at,
      row.repeat,
      nowIso,
      ctx.conversationId,
      ctx.agentUserId,
      ctx.timeZone
    )
    .run();
  linkReminder(ctx, row);

  return {
    ok: true,
    message: `Saved reminder "${row.title}" for ${describeSchedule(row.remind_at, row.repeat, ctx.timeZone, ctx.now)}.`,
    reminder: summarise(row, ctx.timeZone, ctx.now),
  };
}

async function updateReminderTool(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<ToolResult> {
  const existing = await findOwnReminder(ctx, args.id);
  if (!existing) {
    return { ok: false, error: "No reminder with that id in this chat. Use list_reminders." };
  }
  const time = resolveTime(args, ctx, existing);
  if (!time.ok) {
    return time;
  }
  const validated = validateReminderInput(
    {
      title: stringArg(args, "title"),
      notes: stringArg(args, "notes"),
      remindAt: time.remindAt,
      repeat: args.repeat ?? undefined,
    },
    ctx.now
  );
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  const { title, notes, remindAt, repeat } = validated;
  if (title === undefined && notes === undefined && remindAt === undefined && repeat === undefined) {
    return { ok: false, error: "Nothing to change: give a title, notes, time, date or repeat" };
  }

  // A new time reschedules the reminder in the owner's current time zone.
  const row = await ctx.db
    .prepare(
      `UPDATE reminders
          SET title = COALESCE(?4, title),
              notes = COALESCE(?5, notes),
              remind_at = COALESCE(?6, remind_at),
              repeat = COALESCE(?7, repeat),
              status = CASE WHEN ?6 IS NULL THEN status ELSE 'scheduled' END,
              ${clearOutcomeSql("?6")},
              timezone = CASE WHEN ?6 IS NULL THEN timezone ELSE ?8 END,
              updated_at = ?9
        WHERE id = ?1 AND user_id = ?2 AND agent_user_id = ?3
        RETURNING ${REMINDER_COLUMNS}`
    )
    .bind(
      existing.id,
      ctx.ownerId,
      ctx.agentUserId,
      title ?? null,
      notes ?? null,
      remindAt ?? null,
      repeat ?? null,
      ctx.timeZone,
      ctx.now.toISOString()
    )
    .first<ReminderRow>();
  if (!row) {
    return { ok: false, error: "No reminder with that id in this chat. Use list_reminders." };
  }
  linkReminder(ctx, row);
  return {
    ok: true,
    message: `Updated reminder "${row.title}": ${describeSchedule(row.remind_at, row.repeat, row.timezone, ctx.now)}.`,
    reminder: summarise(row, row.timezone, ctx.now),
  };
}

async function cancelReminderTool(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<ToolResult> {
  const existing = await findOwnReminder(ctx, args.id);
  if (!existing) {
    return { ok: false, error: "No reminder with that id in this chat. Use list_reminders." };
  }
  await ctx.db
    .prepare("DELETE FROM reminders WHERE id = ?1 AND user_id = ?2 AND agent_user_id = ?3")
    .bind(existing.id, ctx.ownerId, ctx.agentUserId)
    .run();
  ctx.links?.delete(existing.id);
  return { ok: true, message: `Cancelled reminder "${existing.title}".` };
}

async function completeReminderTool(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<ToolResult> {
  const existing = await findOwnReminder(ctx, args.id);
  if (!existing) {
    return { ok: false, error: "No reminder with that id in this chat. Use list_reminders." };
  }
  const row = await markReminderDone(ctx.db, { id: existing.id, userId: ctx.ownerId }, ctx.now);
  if (row) {
    linkReminder(ctx, row);
  }
  return row
    ? { ok: true, message: `Marked "${row.title}" as done.` }
    : { ok: false, error: `"${existing.title}" repeats and has not been sent yet, so there is nothing to mark as done.` };
}

async function snoozeReminderTool(
  args: Record<string, unknown>,
  ctx: AgentToolContext
): Promise<ToolResult> {
  const existing = await findOwnReminder(ctx, args.id);
  if (!existing) {
    return { ok: false, error: "No reminder with that id in this chat. Use list_reminders." };
  }
  if (existing.outcome === null) {
    return { ok: false, error: `"${existing.title}" has not been sent yet. Use update_reminder to move it.` };
  }
  const time = resolveTime(args, ctx);
  if (!time.ok) {
    return time;
  }
  if (time.remindAt) {
    const validated = validateReminderInput({ remindAt: time.remindAt }, ctx.now);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    if (existing.status === "scheduled" && time.remindAt >= existing.remind_at) {
      return {
        ok: false,
        error: `"${existing.title}" already comes round again ${formatLocalRelative(Date.parse(existing.remind_at), ctx.now.getTime(), ctx.timeZone)}.`,
      };
    }
  }
  const waiting = await keepReminderWaiting(
    ctx.db,
    { id: existing.id, userId: ctx.ownerId, until: time.remindAt },
    ctx.now
  );
  if (!waiting) {
    return { ok: false, error: "The reminder changed just now. Use list_reminders and try again." };
  }
  const { row } = waiting;
  linkReminder(ctx, row);
  const when = row.follow_up_at ?? row.remind_at;
  return {
    ok: true,
    message: `I'll ask you again about "${row.title}" ${describeFollowUp(when, ctx.now, ctx.timeZone)}.`,
  };
}

async function listRemindersTool(ctx: AgentToolContext): Promise<ToolResult> {
  const rows = await listAgentReminders(ctx);
  return {
    ok: true,
    message: rows.length === 0 ? "No open reminders in this chat." : `${rows.length} reminder(s).`,
    reminders: rows.map((row) => summarise(row, row.timezone, ctx.now)),
  };
}

/** What a write returns to the model: the revision lets it go on to rewrite, the text is not repeated. */
function savedNote(note: AgentNoteRow): Record<string, unknown> {
  return { id: note.id, title: note.title, revision: note.revision, length: note.content.length };
}

async function createNoteTool(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolResult> {
  const result = await createAgentNote(
    ctx,
    { title: stringArg(args, "title") ?? "", content: stringArg(args, "content") ?? "" },
    ctx.now
  );
  if (result.ok) {
    ctx.links?.set(result.note.id, { type: "note", id: result.note.id, title: result.note.title });
  }
  return result.ok
    ? { ok: true, message: `Saved the note "${result.note.title}".`, note: savedNote(result.note) }
    : result;
}

async function readNoteTool(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolResult> {
  const result = await readAgentNote(ctx, stringArg(args, "id") ?? "");
  if (!result.ok) {
    return result;
  }
  const { id, title, content, revision } = result.note;
  return { ok: true, message: `Read the note "${title}".`, note: { id, title, content, revision } };
}

/** Models often fill unused optional arguments with an empty string; those count as left out. */
function filledArg(args: Record<string, unknown>, key: string): string | undefined {
  return stringArg(args, key) || undefined;
}

async function updateNoteTool(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolResult> {
  const result = await updateAgentNote(
    ctx,
    stringArg(args, "id") ?? "",
    {
      title: filledArg(args, "title"),
      append: filledArg(args, "append"),
      find: filledArg(args, "find"),
      replace: stringArg(args, "replace"),
      content: filledArg(args, "content"),
      revision: args.revision === undefined ? undefined : Number(args.revision),
    },
    ctx.now
  );
  if (result.ok) {
    ctx.links?.set(result.note.id, { type: "note", id: result.note.id, title: result.note.title });
  }
  return result.ok
    ? { ok: true, message: `Updated the note "${result.note.title}".`, note: savedNote(result.note) }
    : result;
}

async function deleteNoteTool(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolResult> {
  const id = stringArg(args, "id") ?? "";
  const result = await deleteAgentNote(ctx, id);
  if (result.ok) {
    ctx.links?.delete(id);
  }
  return result.ok ? { ok: true, message: `Deleted the note "${result.title}".` } : result;
}

/** Runs one tool call. Never throws: errors become a result the model can read. */
export async function runAgentTool(call: AgentToolCall, ctx: AgentToolContext): Promise<ToolResult> {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = call.function.arguments ? JSON.parse(call.function.arguments) : {};
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    } else {
      return { ok: false, error: "Arguments must be a JSON object" };
    }
  } catch {
    // Usually a long note cut off at the model's output limit.
    return call.function.name === "create_note" || call.function.name === "update_note"
      ? {
          ok: false,
          error: "The note text was cut off, so nothing was saved.",
          next_step: "Write it in shorter parts: the first part now, then update_note with append.",
        }
      : { ok: false, error: "Arguments are not valid JSON" };
  }

  try {
    if (ctx.mcp?.has(call.function.name)) {
      return await ctx.mcp.call(call.function.name, args);
    }
    switch (call.function.name) {
      case "create_reminder":
        return await createReminderTool(args, ctx);
      case "list_reminders":
        return await listRemindersTool(ctx);
      case "update_reminder":
        return await updateReminderTool(args, ctx);
      case "cancel_reminder":
        return await cancelReminderTool(args, ctx);
      case "complete_reminder":
        return await completeReminderTool(args, ctx);
      case "snooze_reminder":
        return await snoozeReminderTool(args, ctx);
      case "add_memory": {
        const text = stringArg(args, "text") ?? "";
        const result = await changeAgentMemory(ctx.db, ctx.ownerId, ctx.agentUserId, (memory) =>
          addMemoryFact(memory, text, ctx.now)
        );
        return result.ok ? { ok: true, message: result.message, id: result.id } : result;
      }
      case "remove_memory": {
        const id = stringArg(args, "id") ?? "";
        const result = await changeAgentMemory(ctx.db, ctx.ownerId, ctx.agentUserId, (memory) =>
          removeMemoryFact(memory, id.trim().replace(/^\[|\]$/g, ""))
        );
        return result.ok ? { ok: true, message: result.message } : result;
      }
      case "create_note":
        return await createNoteTool(args, ctx);
      case "read_note":
        return await readNoteTool(args, ctx);
      case "update_note":
        return await updateNoteTool(args, ctx);
      case "delete_note":
        return await deleteNoteTool(args, ctx);
      default:
        return { ok: false, error: `Unknown tool: ${call.function.name}` };
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "agent_tool_failed",
        tool: call.function.name,
        message: error instanceof Error ? error.message : "unknown_error",
      })
    );
    return { ok: false, error: "The tool failed. Tell the owner to try again later." };
  }
}

/** Tools that change nothing, so their confirmations are not worth telling the owner. */
const READ_ONLY_TOOLS = new Set(["list_reminders", "read_note"]);

/** A failed tool in words for the owner, used when the model never answers in text itself. */
function describeToolError(outcome: ToolError): string {
  const options = outcome.suggestions?.length
    ? ` I could do one of these instead:\n${outcome.suggestions.map((option) => `- ${option}`).join("\n")}`
    : "";
  return `Sorry, that didn't work: ${outcome.error}${options}`;
}

export type AgentTurnResult = (
  | { ok: true; text: string }
  | { ok: false; status: 429 | 502; error: string }
) & {
  toolCalls: number;
  modelCalls: number;
  /** Every model and tool call, for the admin trace (lib/agent-trace.ts). */
  steps: AgentTraceStep[];
  /** Notes and reminders this turn saved and did not delete again, to link from the reply. */
  links: MessageLink[];
};

/**
 * One agent reply: calls the model with the tools, runs the tools it asks for, feeds the results
 * back, and stops when it answers in text or after the most model calls allowed. If it never answers, or a
 * call fails after tools ran, the server's own confirmations of everything saved in the turn become
 * the reply, so the owner always learns what was actually done.
 */
export async function runAgentTurn(params: {
  apiKey: string;
  /** OpenRouter model id (lib/agent-models.ts). */
  model: string;
  system: string;
  history: AgentChatTurn[];
  ctx: AgentToolContext;
  /**
   * Told about every request to the model as it ends. The caller collects them, so they are not
   * lost if this throws partway through.
   */
  onModelCall?: (call: AgentModelCall) => void;
}): Promise<AgentTurnResult> {
  const messages: AgentToolMessage[] = [{ role: "system", content: params.system }, ...params.history];
  const steps: AgentTraceStep[] = [];
  let toolCallCount = 0;
  let modelCalls = 0;
  /** What the tools changed, over the whole turn. */
  const saved: string[] = [];
  /** What went wrong in the last round only: the model may have put earlier failures right. */
  let problems: string[] = [];
  const links = new Map<string, MessageLink>();
  const ctx: AgentToolContext = { ...params.ctx, links };
  const done = (result: { ok: true; text: string } | { ok: false; status: 429 | 502; error: string }) =>
    ({
      ...result,
      toolCalls: toolCallCount,
      modelCalls,
      steps,
      links: [...links.values()],
    }) as AgentTurnResult;

  /** The reply when the model gives none: what was done, or else its failure. */
  const doneWithoutAnswer = (failure: { ok: false; status: 429 | 502; error: string }) => {
    const lines = [...new Set([...saved, ...problems])];
    return done(lines.length > 0 ? { ok: true, text: lines.join("\n") } : failure);
  };

  const tools = ctx.mcp ? [...AGENT_TOOLS, ...ctx.mcp.specs] : AGENT_TOOLS;
  const maxModelCalls = ctx.mcp ? MAX_MODEL_CALLS_WITH_MCP : MAX_MODEL_CALLS;
  for (let call = 1; call <= maxModelCalls; call += 1) {
    const isLastCall = call === maxModelCalls;
    const started = Date.now();
    const usage: { tokens?: number; cost?: number } = {};
    const result = await agentCompletionWithOpenRouter({
      apiKey: params.apiKey,
      model: params.model,
      messages,
      tools,
      toolChoice: isLastCall ? "none" : "auto",
      onAttempt: (attempt) => {
        const { totalTokens, cost } = attempt.usage;
        if (totalTokens !== null) {
          usage.tokens = (usage.tokens ?? 0) + totalTokens;
        }
        if (cost !== null) {
          usage.cost = (usage.cost ?? 0) + cost;
        }
        params.onModelCall?.({ ...attempt, callIndex: call });
      },
    });
    modelCalls += 1;
    if (!result.ok) {
      steps.push({ kind: "model", model: null, ms: Date.now() - started, ok: false, error: result.error, ...usage });
      return doneWithoutAnswer(result);
    }
    const calls = result.toolCalls;
    steps.push({
      kind: "model",
      model: result.model,
      ms: Date.now() - started,
      ok: true,
      ...(result.text ? { text: cutText(result.text) } : {}),
      ...(calls.length > 0 ? { toolCalls: calls.map((toolCall) => toolCall.function.name) } : {}),
      ...usage,
    });
    // Tool calls a model makes on the last call anyway are not run: it could not see the results.
    if (calls.length === 0 || (isLastCall && result.text)) {
      return done({ ok: true, text: result.text });
    }
    if (isLastCall) {
      break;
    }

    messages.push({ role: "assistant", content: result.text, tool_calls: calls });
    problems = [];
    for (const [index, toolCall] of calls.entries()) {
      const toolStarted = Date.now();
      if (index >= MAX_TOOL_CALLS_PER_RESPONSE) {
        const skipped: ToolError = {
          ok: false,
          error: `Not run: only ${MAX_TOOL_CALLS_PER_RESPONSE} tool calls run at a time. Call it again if you can, otherwise tell the owner it was not done.`,
        };
        steps.push({
          kind: "tool",
          name: toolCall.function.name,
          ...traceToolCall(toolCall.function.name, toolCall.function.arguments, skipped),
          ok: false,
          ms: 0,
        });
        messages.push({ role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(skipped) });
        continue;
      }
      const outcome = await runAgentTool(toolCall, ctx);
      toolCallCount += 1;
      steps.push({
        kind: "tool",
        name: toolCall.function.name,
        ...traceToolCall(toolCall.function.name, toolCall.function.arguments, outcome),
        ok: outcome.ok,
        ms: Date.now() - toolStarted,
      });
      if (!outcome.ok) {
        problems.push(describeToolError(outcome));
      } else if (
        !READ_ONLY_TOOLS.has(toolCall.function.name) &&
        !ctx.mcp?.isReadOnly(toolCall.function.name)
      ) {
        saved.push(outcome.message);
      }
      messages.push({ role: "tool", tool_call_id: toolCall.id, content: JSON.stringify(outcome) });
    }
    const skippedCount = calls.length - MAX_TOOL_CALLS_PER_RESPONSE;
    if (skippedCount > 0) {
      problems.push(
        `I didn't get to ${skippedCount} more ${skippedCount === 1 ? "thing" : "things"} you asked for. Please ask me again for the rest.`
      );
    }
  }

  return doneWithoutAnswer({ ok: false, status: 502, error: "no answer after the last model call" });
}
