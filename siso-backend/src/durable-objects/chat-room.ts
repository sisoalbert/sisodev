import { DurableObject } from "cloudflare:workers";
import { type AgentModelCall, recordAgentModelCalls } from "../lib/agent-costs.ts";
import { listAgentNoteHeadings } from "../lib/agent-notes.ts";
import { loadAgentMcpTools, mcpKey } from "../lib/agent-mcp.ts";
import { listAgentReminders, PROMPT_REMINDER_LIMIT, runAgentTurn } from "../lib/agent-tools.ts";
import {
  type AgentRun,
  recordAgentActivity,
  redactRunSteps,
  runMetrics,
  type StoredAgentRun,
} from "../lib/agent-trace.ts";
import {
  AGENT_HISTORY_LIMIT,
  buildAgentSystemPrompt,
  describeVoiceMessage,
  loadAgentPersona,
  stampOwnerMessage,
  stripMessageStamp,
} from "../lib/agents.ts";
import { aiLimitResetDay, emailIfAiLimitReached, isOverAiLimit } from "../lib/ai-limits.ts";
import {
  type ChatMessage,
  type MessageLink,
  type ConversationSnapshot,
  type InboxConversationState,
  type InboxServerEvent,
  inboxStateForUser,
  type MessageReaction,
  type MessageReactionState,
  type MessageReactionUpdate,
  type RoomServerEvent,
  syncConversationSnapshot,
  truncatePreview,
  withReaction,
} from "../lib/chats.ts";
import {
  chatNotificationGroup,
  markNotificationGroupRead,
  notifyUser,
  retractNotification,
} from "../lib/notifications.ts";
import { deleteAssetObjects } from "../lib/note-assets.ts";
import type { AgentChatTurn } from "../lib/openrouter.ts";
import { D1RateLimiter, RATE_LIMITS } from "../lib/rate-limit.ts";
import {
  describeFollowUp,
  DONE_EMOJI,
  keepReminderWaiting,
  markReminderDone,
  NOT_YET_EMOJI,
  withoutSkinTone,
} from "../lib/reminder-outcomes.ts";
import { REMINDER_TEXT_PREFIX } from "../lib/reminders.ts";
import { DEFAULT_TIME_ZONE } from "../lib/timezones.ts";
import { TRANSCRIPTION_MODEL, transcribeVoice } from "../lib/transcription.ts";
import {
  MAX_CHAT_BODY_BYTES,
  MAX_CHAT_MESSAGE_LENGTH,
  validateChatMessageInput,
  validateMarkReadInput,
} from "../lib/validation.ts";
import {
  type StoredVoice,
  toVoiceMessage,
  VOICE_MESSAGE_TEXT,
  type VoiceMessage,
  type VoiceUpdate,
} from "../lib/voice.ts";
import type { AppBindings } from "../types.ts";

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 100;
const SEND_RATE_LIMIT_COUNT = 30;
const SEND_RATE_LIMIT_WINDOW_MS = 10_000;
/** Agent run traces kept per room (oldest dropped first). */
const AGENT_RUN_LIMIT = 300;
/** Deleted message ids kept per room (never their text) for clients that were offline. */
const DELETED_MESSAGE_LIMIT = 200;
/** Messages with the newest reaction changes sent to a device that (re)connects. */
const REACTION_CATCH_UP_LIMIT = 100;
/** Transcribed voice messages sent to a device that (re)connects. */
const VOICE_CATCH_UP_LIMIT = 20;
/** Voice messages transcribed for one reply; more than this unanswered is very unlikely. */
const MAX_TRANSCRIPTIONS_PER_RUN = 5;
const MESSAGE_COLUMNS = "seq, id, client_id, sender_id, text, created_at, audio, links";
/** What an agent puts on a message once it starts working on it. */
const AGENT_SEEN_EMOJI = "👀";

const AGENT_FALLBACK_REPLY = "Sorry, I couldn't come up with a reply just now. Please try again.";
const AGENT_INTERRUPTED_REPLY =
  "Sorry, I was interrupted before I could finish replying. Something you asked me to save or change may already be done, so please check before asking again.";
const AGENT_VOICE_FAILED_REPLY =
  "Sorry, I couldn't make out that voice message. Please try again, or type it instead.";
const AGENT_RATE_LIMITED_REPLY =
  "You're sending a lot of messages. Give me a few minutes and try again.";

const agentLimitReply = (now: Date) =>
  `You've reached your AI limit for this month, so I can't reply for now. It resets on ${aiLimitResetDay(now)}.`;

type RoomSocketAttachment = {
  userId: string;
  conversationId: string;
};

type RoomMetaRow = {
  conversation_id: string;
  user_a_id: string;
  user_b_id: string;
};

type ParticipantRow = {
  user_id: string;
  read_seq: number;
  read_at: string | null;
};

type MessageRow = {
  seq: number;
  id: string;
  client_id: string | null;
  sender_id: string;
  text: string;
  created_at: string;
  /** JSON StoredVoice for a voice message. */
  audio: string | null;
  /** JSON MessageLink[] for an agent's message about notes or reminders. */
  links: string | null;
};

export type MessagePageResult = {
  messages: ChatMessage[];
  hasMore: boolean;
  myReadSeq: number;
  peerReadSeq: number;
};

export type SendMessageResult =
  | {
      ok: true;
      duplicate: boolean;
      message: ChatMessage;
      myReadSeq: number;
      peerReadSeq: number;
    }
  | {
      ok: false;
      status: 400 | 403 | 429;
      code: string;
      error: string;
    };

export type MarkReadResult =
  | {
      ok: true;
      readSeq: number;
      unreadCount: number;
    }
  | {
      ok: false;
      status: 400 | 403;
      error: string;
    };

export type DeleteMessageResult =
  | { ok: true }
  | {
      ok: false;
      status: 403 | 404 | 429;
      error: string;
    };

export type SetReactionResult =
  | ({ ok: true } & MessageReactionState)
  | {
      ok: false;
      status: 403 | 404 | 429 | 503;
      error: string;
    };

type ReactionRow = {
  seq: number;
  message_id: string;
  reactions: string;
  rev: number;
};

type ReminderPostRow = {
  message_id: string;
  reminder_id: string;
  occurrence: string;
  not_yet_answered: number;
};

/** The two answers to a reminder; giving one replaces the other. */
const OPPOSITE_ANSWER: Record<string, string | undefined> = {
  [DONE_EMOJI]: NOT_YET_EMOJI,
  [NOT_YET_EMOJI]: DONE_EMOJI,
};

type AgentRunRow = {
  id: string;
  trigger: string;
  started_at: string;
  duration_ms: number;
  answered_seq: number | null;
  reply_seq: number | null;
  outcome: string;
  error: string | null;
  model_calls: number;
  tool_calls: number;
  steps: string;
};

function mapAgentRunRow(row: AgentRunRow): StoredAgentRun {
  return {
    id: row.id,
    trigger: row.trigger as AgentRun["trigger"],
    startedAt: row.started_at,
    durationMs: row.duration_ms,
    answeredSeq: row.answered_seq,
    replySeq: row.reply_seq,
    outcome: row.outcome as AgentRun["outcome"],
    error: row.error,
    modelCalls: row.model_calls,
    toolCalls: row.tool_calls,
    stepsJson: row.steps,
  };
}

function mapMessageRow(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    seq: row.seq,
    clientId: row.client_id,
    senderId: row.sender_id,
    text: row.text,
    createdAt: row.created_at,
    reactions: [],
    reactionsRev: 0,
    ...(row.audio ? { audio: toVoiceMessage(JSON.parse(row.audio) as StoredVoice) } : {}),
    ...(row.links ? { links: JSON.parse(row.links) as MessageLink[] } : {}),
  };
}

/**
 * Per-conversation Durable Object (one instance per 1:1 chat, addressed by `conversationId`).
 *
 * Responsibilities:
 * - Authoritative SQLite message log with monotonic `seq` ordering and `(sender_id, client_id)`
 *   idempotency.
 * - Authoritative per-participant `read_seq` watermarks for instant read receipts and exact
 *   unread counts.
 * - Hibernatable WebSocket fan-out to all connected devices in the room.
 * - Syncs conversation summaries to D1 and pushes live updates to both participants' `UserInbox` DOs.
 */
export class ChatRoom extends DurableObject<AppBindings> {
  // Short-window in-memory burst limiter per participant and action (safe to reset across hibernation).
  private readonly sendTimestamps = new Map<string, number[]>();
  // The AI agent in this room, if any. `undefined` until looked up; a room's participants never
  // change, so the answer is kept for as long as the object stays in memory.
  private agentUserId: string | null | undefined;
  // Whether this instance is writing a reply. A started reply (`agent_pending.started_seq`) that no
  // instance is writing was interrupted.
  private isReplying = false;

  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);

    // Handle keepalive pings at the edge without waking the Durable Object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));

    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS room_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          conversation_id TEXT NOT NULL,
          user_a_id TEXT NOT NULL,
          user_b_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS participants (
          user_id TEXT PRIMARY KEY,
          read_seq INTEGER NOT NULL DEFAULT 0,
          read_at TEXT
        );
        CREATE TABLE IF NOT EXISTS messages (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          client_id TEXT,
          sender_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client
          ON messages(sender_id, client_id) WHERE client_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS deleted_messages (
          n INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL UNIQUE
        );
        -- One row per message that ever had a reaction: 'reactions' is JSON (MessageReaction[]) and
        -- stays as [] once all are removed, so devices that were offline learn about that too.
        CREATE TABLE IF NOT EXISTS message_reactions (
          seq INTEGER PRIMARY KEY,
          message_id TEXT NOT NULL,
          reactions TEXT NOT NULL,
          rev INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_message_reactions_rev ON message_reactions(rev);
        CREATE TABLE IF NOT EXISTS sync_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL DEFAULT 0,
          synced_version INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO sync_state (id, version, synced_version) VALUES (1, 0, 0);
        -- At most one agent reply is owed at a time. The row stays until the reply is stored.
        CREATE TABLE IF NOT EXISTS agent_pending (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          -- The newest message to answer.
          after_seq INTEGER NOT NULL,
          -- The oldest one.
          first_seq INTEGER,
          -- The after_seq a run is answering, set before it calls the model or any tool.
          started_seq INTEGER
        );
        -- The newest message the agent's model has been given (it carries the agent's 👀).
        CREATE TABLE IF NOT EXISTS agent_seen (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          seq INTEGER NOT NULL
        );
        -- Which message posted which reminder, so the owner's 👍 or 👎 on it answers the reminder.
        -- 'occurrence' is the reminder's last_sent_at: follow-ups share it, the next day's does not.
        CREATE TABLE IF NOT EXISTS reminder_posts (
          message_id TEXT PRIMARY KEY,
          reminder_id TEXT NOT NULL,
          occurrence TEXT NOT NULL,
          -- 1 once the agent has answered a 👎 on this message.
          not_yet_answered INTEGER NOT NULL DEFAULT 0
        );
        -- Traces of the agent's runs (model and tool calls) for the admin dashboard; the newest
        -- AGENT_RUN_LIMIT are kept. 'steps' is JSON (lib/agent-trace.ts AgentTraceStep[]).
        CREATE TABLE IF NOT EXISTS agent_runs (
          id TEXT PRIMARY KEY,
          trigger TEXT NOT NULL,
          started_at TEXT NOT NULL,
          duration_ms INTEGER NOT NULL,
          answered_seq INTEGER,
          reply_seq INTEGER,
          outcome TEXT NOT NULL,
          error TEXT,
          model_calls INTEGER NOT NULL DEFAULT 0,
          tool_calls INTEGER NOT NULL DEFAULT 0,
          steps TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX IF NOT EXISTS idx_agent_runs_started ON agent_runs(started_at);
        CREATE INDEX IF NOT EXISTS idx_agent_runs_reply ON agent_runs(reply_seq);
      `);
      // Rooms created before voice messages or links lack these columns.
      const columns = this.ctx.storage.sql
        .exec<{ name: string }>("SELECT name FROM pragma_table_info('messages')")
        .toArray()
        .map((column) => column.name);
      for (const name of ["audio", "links"]) {
        if (!columns.includes(name)) {
          this.ctx.storage.sql.exec(`ALTER TABLE messages ADD COLUMN ${name} TEXT`);
        }
      }
      // On an agent's reply: the newest message it answers. Newer ones may have a lower seq than
      // the reply, when they arrived while it was being written.
      if (!columns.includes("answers_seq")) {
        this.ctx.storage.sql.exec("ALTER TABLE messages ADD COLUMN answers_seq INTEGER");
      }
      const pendingColumns = this.ctx.storage.sql
        .exec<{ name: string }>("SELECT name FROM pragma_table_info('agent_pending')")
        .toArray()
        .map((column) => column.name);
      for (const name of ["first_seq", "started_seq"]) {
        if (!pendingColumns.includes(name)) {
          this.ctx.storage.sql.exec(`ALTER TABLE agent_pending ADD COLUMN ${name} INTEGER`);
        }
      }
    });
  }

  private getMeta(): RoomMetaRow | null {
    const rows = this.ctx.storage.sql
      .exec<RoomMetaRow>("SELECT conversation_id, user_a_id, user_b_id FROM room_meta WHERE id = 1")
      .toArray();
    return rows[0] ?? null;
  }

  private ensureMetaSync(conversationId: string, userAId: string, userBId: string): RoomMetaRow {
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO room_meta (id, conversation_id, user_a_id, user_b_id) VALUES (1, ?, ?, ?)",
      conversationId,
      userAId,
      userBId
    );
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO participants (user_id, read_seq) VALUES (?, 0)",
      userAId
    );
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO participants (user_id, read_seq) VALUES (?, 0)",
      userBId
    );
    return { conversation_id: conversationId, user_a_id: userAId, user_b_id: userBId };
  }

  private getReadWatermarks(userId: string): { myReadSeq: number; peerReadSeq: number } {
    const rows = this.ctx.storage.sql
      .exec<ParticipantRow>("SELECT user_id, read_seq, read_at FROM participants")
      .toArray();
    let myReadSeq = 0;
    let peerReadSeq = 0;
    for (const row of rows) {
      if (row.user_id === userId) {
        myReadSeq = row.read_seq;
      } else {
        peerReadSeq = row.read_seq;
      }
    }
    return { myReadSeq, peerReadSeq };
  }

  private countUnreadForUser(userId: string, readSeq: number): number {
    const rows = this.ctx.storage.sql
      .exec<{ count: number }>(
        "SELECT COUNT(*) AS count FROM messages WHERE sender_id != ? AND seq > ?",
        userId,
        readSeq
      )
      .toArray();
    return rows[0]?.count ?? 0;
  }

  /**
   * Builds the authoritative conversation state. With `bump`, first increments the monotonic
   * snapshot version (call inside the same `transactionSync` as the mutation it describes).
   */
  private buildSnapshotSync(meta: RoomMetaRow, bump: boolean): ConversationSnapshot {
    const sql = this.ctx.storage.sql;
    if (bump) {
      sql.exec("UPDATE sync_state SET version = version + 1 WHERE id = 1");
    }
    const { version } = sql
      .exec<{ version: number }>("SELECT version FROM sync_state WHERE id = 1")
      .one();
    const last = sql
      .exec<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
         FROM messages ORDER BY seq DESC LIMIT 1`
      )
      .toArray()[0];
    const readSeqOf = (userId: string): number =>
      sql
        .exec<{ read_seq: number }>("SELECT read_seq FROM participants WHERE user_id = ?", userId)
        .toArray()[0]?.read_seq ?? 0;

    const userAReadSeq = readSeqOf(meta.user_a_id);
    const userBReadSeq = readSeqOf(meta.user_b_id);
    return {
      version,
      lastMessage: last
        ? {
            id: last.id,
            seq: last.seq,
            text: truncatePreview(last.text),
            senderId: last.sender_id,
            createdAt: last.created_at,
          }
        : null,
      userAReadSeq,
      userBReadSeq,
      userAUnreadCount: this.countUnreadForUser(meta.user_a_id, userAReadSeq),
      userBUnreadCount: this.countUnreadForUser(meta.user_b_id, userBReadSeq),
    };
  }

  /** Pushes a snapshot to D1 (version-guarded) and records success so failures can be healed. */
  private async syncD1(meta: RoomMetaRow, snapshot: ConversationSnapshot): Promise<void> {
    try {
      await syncConversationSnapshot(this.env.DB, meta.conversation_id, snapshot);
      this.ctx.storage.sql.exec(
        "UPDATE sync_state SET synced_version = MAX(synced_version, ?) WHERE id = 1",
        snapshot.version
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat_d1_sync_failed",
          conversationId: meta.conversation_id,
          version: snapshot.version,
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  /** Retries the D1 summary write if an earlier one failed (D1 is only an index of this room). */
  private async healD1IfDirty(meta: RoomMetaRow | null): Promise<void> {
    if (!meta) {
      return;
    }
    const state = this.ctx.storage.sql
      .exec<{ version: number; synced_version: number }>(
        "SELECT version, synced_version FROM sync_state WHERE id = 1"
      )
      .one();
    if (state.version > state.synced_version) {
      await this.syncD1(meta, this.buildSnapshotSync(meta, false));
    }
  }

  private async notifyInboxes(
    meta: RoomMetaRow,
    snapshot: ConversationSnapshot,
    build: (state: InboxConversationState) => InboxServerEvent
  ): Promise<void> {
    // An agent has no devices, so it never gets (or creates) an inbox.
    const agentId = await this.getAgentUserId(meta);
    await Promise.allSettled([
      meta.user_a_id === agentId
        ? Promise.resolve()
        : this.env.USER_INBOXES.getByName(meta.user_a_id).notify(
            build(inboxStateForUser(meta.conversation_id, snapshot, true))
          ),
      meta.user_b_id === agentId
        ? Promise.resolve()
        : this.env.USER_INBOXES.getByName(meta.user_b_id).notify(
            build(inboxStateForUser(meta.conversation_id, snapshot, false))
          ),
    ]);
  }

  /** The agent among this room's two participants, or null for a chat between people. */
  private async getAgentUserId(meta: RoomMetaRow): Promise<string | null> {
    if (this.agentUserId !== undefined) {
      return this.agentUserId;
    }
    try {
      const row = await this.env.DB.prepare(
        "SELECT user_id FROM agents WHERE user_id IN (?1, ?2) LIMIT 1"
      )
        .bind(meta.user_a_id, meta.user_b_id)
        .first<{ user_id: string }>();
      this.agentUserId = row?.user_id ?? null;
      return this.agentUserId;
    } catch (error) {
      // Not cached: the next call tries again.
      console.error(
        JSON.stringify({
          event: "chat_agent_lookup_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
      return null;
    }
  }

  /**
   * Queues a reply from the room's agent and wakes the alarm that writes it. Replies run in an
   * alarm, not inline, so a slow model never delays the user's own send and the work survives the
   * Durable Object being evicted.
   */
  private async scheduleAgentReply(afterSeq: number): Promise<void> {
    this.ctx.storage.sql.exec(
      `INSERT INTO agent_pending (id, after_seq, first_seq) VALUES (1, ?1, ?1)
       ON CONFLICT(id) DO UPDATE SET after_seq = MAX(after_seq, excluded.after_seq)`,
      afterSeq
    );
    await this.ctx.storage.setAlarm(Date.now());
  }

  /** Settles the reply owed up to `seq`; messages that arrived since are still owed one. */
  private finishPendingReply(seq: number): void {
    this.ctx.storage.sql.exec("DELETE FROM agent_pending WHERE after_seq <= ?", seq);
    this.ctx.storage.sql.exec(
      "UPDATE agent_pending SET started_seq = NULL, first_seq = MAX(COALESCE(first_seq, 0), ?)",
      seq + 1
    );
  }

  /**
   * The conversation up to the message being answered. Each reply is placed right after the message
   * it answered, so a message sent while the agent was writing never looks answered already.
   */
  private recentTurnsForAgent(
    agentUserId: string,
    timeZone: string,
    uptoSeq: number
  ): AgentChatTurn[] {
    const rows = this.ctx.storage.sql
      .exec<{
        seq: number;
        answers_seq: number | null;
        sender_id: string;
        text: string;
        created_at: string;
        audio: string | null;
      }>(
        `SELECT seq, answers_seq, sender_id, text, created_at, audio FROM messages
          WHERE seq <= ?1 OR answers_seq < ?1 ORDER BY seq DESC LIMIT ?2`,
        uptoSeq,
        AGENT_HISTORY_LIMIT
      )
      .toArray()
      .sort((a, b) => (a.answers_seq ?? a.seq) - (b.answers_seq ?? b.seq) || a.seq - b.seq);
    return rows.map((row) => {
      if (row.sender_id === agentUserId) {
        return { role: "assistant", content: row.text };
      }
      const text = row.audio
        ? describeVoiceMessage((JSON.parse(row.audio) as StoredVoice).transcription)
        : row.text;
      return { role: "user", content: stampOwnerMessage(text, row.created_at, timeZone) };
    });
  }

  /**
   * Transcribes the owner's voice messages the agent is about to read, and shows the text under
   * each one. Runs after the limit checks, so a voice message sent at a limit costs nothing until
   * a later reply includes it. A failure is stored too, so it is never paid for twice.
   */
  private async transcribeForAgent(
    agentUserId: string,
    apiKey: string,
    onModelCall: (call: AgentModelCall) => void
  ): Promise<AgentRun["steps"]> {
    const waiting = this.ctx.storage.sql
      .exec<{ id: string; sender_id: string; audio: string | null }>(
        "SELECT id, sender_id, audio FROM messages ORDER BY seq DESC LIMIT ?",
        AGENT_HISTORY_LIMIT
      )
      .toArray()
      .flatMap((row) => {
        const voice = row.audio ? (JSON.parse(row.audio) as StoredVoice) : null;
        const isOpen = voice?.transcriptionStatus === "pending" || voice?.transcriptionStatus === null;
        return voice && isOpen && row.sender_id !== agentUserId ? [{ id: row.id, voice }] : [];
      })
      .slice(0, MAX_TRANSCRIPTIONS_PER_RUN);

    return Promise.all(
      waiting.map(async ({ id, voice }) => {
        const started = Date.now();
        let cost: number | null = null;
        let transcription: string | null = null;
        let error: string | undefined;
        try {
          const object = await this.env.NOTE_FILES.get(voice.key);
          if (!object) {
            throw new Error("recording not found");
          }
          const result = await transcribeVoice({
            apiKey,
            audio: await object.arrayBuffer(),
            mime: voice.mime,
            onAttempt: (attempt) => {
              if (attempt.usage.cost !== null) {
                cost = (cost ?? 0) + attempt.usage.cost;
              }
              onModelCall({ ...attempt, callIndex: 0 });
            },
          });
          if (result.ok) {
            transcription = result.text;
          } else {
            error = result.error;
          }
        } catch (cause) {
          error = cause instanceof Error ? cause.message : "unknown_error";
        }
        const updated: StoredVoice = {
          ...voice,
          transcription,
          transcriptionStatus: transcription === null ? "failed" : "done",
        };
        const written = this.ctx.storage.sql.exec(
          "UPDATE messages SET audio = ? WHERE id = ?",
          JSON.stringify(updated),
          id
        ).rowsWritten;
        // Nothing is written when the message was deleted in the meantime.
        if (written > 0) {
          this.broadcast({ type: "message.voice", messageId: id, audio: toVoiceMessage(updated) });
        }
        return {
          kind: "transcription" as const,
          model: TRANSCRIPTION_MODEL,
          ms: Date.now() - started,
          ok: transcription !== null,
          ...(error ? { error } : {}),
          ...(cost !== null ? { cost } : {}),
        };
      })
    );
  }

  /** Whether all there is to answer is one voice message that could not be transcribed. */
  private isOnlyFailedVoice(agentUserId: string, seq: number): boolean {
    const [newest, previous] = this.ctx.storage.sql
      .exec<{ seq: number; sender_id: string; audio: string | null }>(
        "SELECT seq, sender_id, audio FROM messages WHERE seq <= ? ORDER BY seq DESC LIMIT 2",
        seq
      )
      .toArray();
    return (
      newest?.seq === seq &&
      newest.audio !== null &&
      (JSON.parse(newest.audio) as StoredVoice).transcriptionStatus === "failed" &&
      (!previous || previous.sender_id === agentUserId)
    );
  }

  /**
   * Answers the newest message(s) to the agent. The pending row stays until the reply is stored, so
   * a run cut off by a deploy or crash is picked up when the alarm runs again.
   */
  override async alarm(): Promise<void> {
    if (this.isReplying) {
      return;
    }
    const pending = this.ctx.storage.sql
      .exec<{ after_seq: number; started_seq: number | null }>(
        "SELECT after_seq, started_seq FROM agent_pending WHERE id = 1"
      )
      .toArray()[0];
    if (!pending) {
      return;
    }
    this.isReplying = true;
    try {
      await this.writeAgentReply(pending.started_seq ?? pending.after_seq, pending.started_seq !== null);
    } finally {
      this.isReplying = false;
    }
    await this.wakeForPendingReply();
  }

  /** Sets the alarm again when messages arrived during the run. Never throws. */
  private async wakeForPendingReply(): Promise<void> {
    try {
      if (this.ctx.storage.sql.exec("SELECT 1 FROM agent_pending").toArray().length > 0) {
        await this.ctx.storage.setAlarm(Date.now());
      }
    } catch {
      // The chat was deleted during the run, and its tables with it.
    }
  }

  /**
   * One run of the agent, answering up to `seq`. A failure becomes a short apology. An `interrupted`
   * run had already reached the model, whose tools may have saved things, so it is not repeated: the
   * owner is told instead. Throws only when the agent could not be looked up, before anything was
   * done, so that the runtime retries the alarm.
   */
  private async writeAgentReply(seq: number, interrupted: boolean): Promise<void> {
    const meta = this.getMeta();
    const agentId = meta ? await this.getAgentUserId(meta) : null;
    if (meta && this.agentUserId === undefined) {
      throw new Error("agent lookup failed");
    }
    if (!meta || !agentId) {
      this.finishPendingReply(seq);
      return;
    }
    // The run is traced for the admin dashboard whatever happens (lib/agent-trace.ts).
    const startedAt = new Date();
    const run: Omit<AgentRun, "durationMs" | "replySeq"> = {
      id: crypto.randomUUID(),
      trigger: "reply",
      startedAt: startedAt.toISOString(),
      answeredSeq: seq,
      outcome: "ok",
      error: null,
      modelCalls: 0,
      toolCalls: 0,
      steps: [],
    };
    // Collected here, not returned, so requests already made are recorded even if the run throws.
    const modelCalls: AgentModelCall[] = [];
    let ownerId: string | null = null;
    let replySeq: number | null = null;
    const reply = async (text: string, links?: MessageLink[]): Promise<void> => {
      const sent = await this.sendMessage({ senderId: agentId, text, links, answersSeq: seq });
      if (!sent.ok) {
        throw new Error(sent.error);
      }
      replySeq = sent.message.seq;
    };
    try {
      if (interrupted) {
        run.outcome = "error";
        run.error = "interrupted";
        await reply(AGENT_INTERRUPTED_REPLY);
        return;
      }
      const persona = await loadAgentPersona(this.env.DB, agentId);
      if (!persona) {
        return;
      }
      ownerId = persona.ownerId;

      // The agent "reads" what it is about to answer, which shows as read ticks to its owner.
      await this.markRead({ userId: agentId, readSeq: seq });

      // First run in this chat: 👀 starts after the agent's last message, so chats older than the
      // feature are not marked all the way back.
      this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO agent_seen (id, seq)
         SELECT 1, COALESCE(MAX(seq), 0) FROM messages WHERE sender_id = ? AND seq < ?`,
        agentId,
        seq
      );

      const limiter = new D1RateLimiter(this.env.DB);
      const rate = await limiter.consume(
        `agent-reply:user:${persona.ownerId}`,
        RATE_LIMITS.agentReplyUser.limit,
        RATE_LIMITS.agentReplyUser.windowSeconds
      );
      if (!rate.allowed) {
        run.outcome = "rate_limited";
        await reply(AGENT_RATE_LIMITED_REPLY);
        return;
      }

      if (await isOverAiLimit(this.env.DB, persona.ownerId, startedAt)) {
        run.outcome = "limit_reached";
        await reply(agentLimitReply(startedAt));
        return;
      }

      this.markSeenByAgent(agentId, seq);
      // From here on the run costs money and its tools change things, so it is never repeated.
      this.ctx.storage.sql.exec("UPDATE agent_pending SET started_seq = ?", seq);

      const apiKey = this.env.OPENROUTER_API_KEY?.trim();
      let text = AGENT_FALLBACK_REPLY;
      let links: MessageLink[] = [];
      if (apiKey) {
        run.steps = await this.transcribeForAgent(agentId, apiKey, (call) => modelCalls.push(call));
      }
      if (apiKey && this.isOnlyFailedVoice(agentId, seq)) {
        text = AGENT_VOICE_FAILED_REPLY;
        run.outcome = "fallback";
        run.error = "voice message could not be transcribed";
      } else if (apiKey) {
        // Who the tools act for comes from the room, never from the model.
        const now = new Date();
        const toolContext = {
          db: this.env.DB,
          ownerId: persona.ownerId,
          agentUserId: agentId,
          conversationId: meta.conversation_id,
          timeZone: persona.ownerTimeZone ?? DEFAULT_TIME_ZONE,
          now,
        };
        const [reminders, notes, mcp] = await Promise.all([
          listAgentReminders(toolContext, PROMPT_REMINDER_LIMIT),
          listAgentNoteHeadings(toolContext),
          loadAgentMcpTools(this.env.DB, mcpKey(this.env), agentId),
        ]);
        const result = await runAgentTurn({
          apiKey,
          model: persona.model,
          system: buildAgentSystemPrompt(persona, {
            now,
            timeZone: toolContext.timeZone,
            reminders,
            notes,
            mcpServers: mcp?.serverNames,
          }),
          history: this.recentTurnsForAgent(agentId, toolContext.timeZone, seq),
          ctx: { ...toolContext, mcp },
          onModelCall: (call) => modelCalls.push(call),
        });
        run.steps = [...run.steps, ...result.steps];
        run.modelCalls = result.modelCalls;
        run.toolCalls = result.toolCalls;
        links = result.links;
        const answer = result.ok ? stripMessageStamp(result.text) : "";
        if (answer) {
          text = answer.slice(0, MAX_CHAT_MESSAGE_LENGTH);
        } else {
          run.outcome = "fallback";
          run.error = result.ok ? "empty reply" : result.error;
        }
      } else {
        run.outcome = "not_configured";
        run.error = "OPENROUTER_API_KEY is not set";
        console.error(JSON.stringify({ event: "chat_agent_not_configured" }));
      }
      await reply(text, links);
    } catch (error) {
      run.outcome = "error";
      run.error = error instanceof Error ? error.message : "unknown_error";
      console.error(
        JSON.stringify({
          event: "chat_agent_reply_failed",
          message: run.error,
        })
      );
      try {
        // The error may have come after the reply was stored; then there is nothing to add.
        const stored = this.ctx.storage.sql
          .exec<{ seq: number }>("SELECT seq FROM messages WHERE seq > ?1 AND answers_seq = ?1 LIMIT 1", seq)
          .toArray()[0];
        if (stored) {
          replySeq = stored.seq;
        } else {
          await reply(interrupted ? AGENT_INTERRUPTED_REPLY : AGENT_FALLBACK_REPLY);
        }
      } catch (apologyError) {
        console.error(
          JSON.stringify({
            event: "chat_agent_apology_failed",
            message: apologyError instanceof Error ? apologyError.message : "unknown_error",
          })
        );
      }
    } finally {
      try {
        this.finishPendingReply(seq);
      } catch {
        // The chat was deleted during the run, and its tables with it.
      }
      this.saveAgentRun(agentId, { ...run, replySeq, durationMs: Date.now() - startedAt.getTime() });
      // After the reply is sent, in the background: recording never delays or breaks it.
      const recorded = recordAgentModelCalls(
        this.env.DB,
        { runId: run.id, agentUserId: agentId, conversationId: meta.conversation_id },
        modelCalls
      );
      this.ctx.waitUntil(
        ownerId ? this.emailAfter(recorded, ownerId, startedAt) : recorded
      );
    }
  }

  /**
   * Puts the agent's 👀 on every owner message it has not seen yet, up to `uptoSeq`. Messages it
   * could not answer (rate or AI limit) get it later, when a reply does include them. Never
   * throws: the reply matters more.
   */
  private markSeenByAgent(agentUserId: string, uptoSeq: number): void {
    try {
      const updates = this.ctx.storage.transactionSync(() => {
        const sql = this.ctx.storage.sql;
        const seen =
          sql.exec<{ seq: number }>("SELECT seq FROM agent_seen WHERE id = 1").toArray()[0]?.seq ?? 0;
        const rows = sql
          .exec<{ seq: number; id: string }>(
            `SELECT seq, id FROM messages WHERE sender_id != ? AND seq > ? AND seq <= ?
              ORDER BY seq DESC LIMIT ?`,
            agentUserId,
            seen,
            uptoSeq,
            AGENT_HISTORY_LIMIT
          )
          .toArray();
        sql.exec("UPDATE agent_seen SET seq = MAX(seq, ?) WHERE id = 1", uptoSeq);
        return rows
          .reverse()
          .map((row) => this.changeReactionSync(row.seq, row.id, agentUserId, AGENT_SEEN_EMOJI, true))
          .filter((update) => update.changed);
      });
      for (const { changed: _changed, ...update } of updates) {
        this.broadcast({ type: "message.reactions", ...update });
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat_agent_seen_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  /** Once this run's cost is saved, tells the owner if it used up their monthly limit. */
  private async emailAfter(recorded: Promise<void>, ownerId: string, now: Date): Promise<void> {
    await recorded;
    await emailIfAiLimitReached(this.env, ownerId, now);
  }

  /**
   * Keeps the run's trace in this room (the newest AGENT_RUN_LIMIT) and adds its counters to D1
   * in the background. Never throws.
   */
  private saveAgentRun(agentUserId: string, run: AgentRun): void {
    try {
      this.ctx.storage.sql.exec(
        `INSERT INTO agent_runs (id, trigger, started_at, duration_ms, answered_seq, reply_seq,
                                 outcome, error, model_calls, tool_calls, steps)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        run.id,
        run.trigger,
        run.startedAt,
        run.durationMs,
        run.answeredSeq,
        run.replySeq,
        run.outcome,
        run.error ? run.error.slice(0, 300) : null,
        run.modelCalls,
        run.toolCalls,
        JSON.stringify(run.steps)
      );
      this.ctx.storage.sql.exec(
        `DELETE FROM agent_runs WHERE id NOT IN
           (SELECT id FROM agent_runs ORDER BY started_at DESC LIMIT ?)`,
        AGENT_RUN_LIMIT
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "agent_run_save_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
    this.ctx.waitUntil(
      recordAgentActivity(this.env.DB, agentUserId, runMetrics(run), new Date(run.startedAt))
    );
  }

  /**
   * All-time numbers for an agent chat, from the message log itself (so they include everything
   * sent before run tracing existed), for the admin dashboard. Read-only.
   */
  async getAgentSummary(input: { agentUserId: string; sinceDay: string }): Promise<{
    ownerMessages: number;
    agentMessages: number;
    reminderPosts: number;
    firstMessageAt: string | null;
    lastMessageAt: string | null;
    byDay: { day: string; owner: number; agent: number }[];
    tracedRuns: number;
    firstTracedAt: string | null;
  }> {
    const sql = this.ctx.storage.sql;
    const totals = sql
      .exec<{
        owner_messages: number;
        agent_messages: number;
        reminder_posts: number;
        first_at: string | null;
        last_at: string | null;
      }>(
        `SELECT COALESCE(SUM(sender_id != ?1), 0) AS owner_messages,
                COALESCE(SUM(sender_id = ?1), 0) AS agent_messages,
                COALESCE(SUM(sender_id = ?1 AND text LIKE ?2), 0) AS reminder_posts,
                MIN(created_at) AS first_at, MAX(created_at) AS last_at
           FROM messages`,
        input.agentUserId,
        `${REMINDER_TEXT_PREFIX}%`
      )
      .one();
    const byDay = sql
      .exec<{ day: string; owner: number; agent: number }>(
        `SELECT substr(created_at, 1, 10) AS day,
                SUM(sender_id != ?1) AS owner, SUM(sender_id = ?1) AS agent
           FROM messages WHERE created_at >= ?2 GROUP BY day ORDER BY day`,
        input.agentUserId,
        input.sinceDay
      )
      .toArray();
    const runs = sql
      .exec<{ runs: number; first_at: string | null }>(
        "SELECT COUNT(*) AS runs, MIN(started_at) AS first_at FROM agent_runs"
      )
      .one();
    return {
      ownerMessages: totals.owner_messages,
      agentMessages: totals.agent_messages,
      reminderPosts: totals.reminder_posts,
      firstMessageAt: totals.first_at,
      lastMessageAt: totals.last_at,
      byDay,
      tracedRuns: runs.runs,
      firstTracedAt: runs.first_at,
    };
  }

  /** The newest agent runs in this chat, newest first, for the owner's details page. Read-only. */
  async getRecentAgentRuns(limit: number): Promise<StoredAgentRun[]> {
    return this.ctx.storage.sql
      .exec<AgentRunRow>("SELECT * FROM agent_runs ORDER BY started_at DESC LIMIT ?", limit)
      .toArray()
      .map(mapAgentRunRow);
  }

  /**
   * A page of this agent chat for the admin dashboard: messages newest first (like getMessages)
   * plus the traces of the agent runs that answered or posted them. Read-only.
   */
  async getAgentThread(input: { beforeSeq?: number; limit?: number }): Promise<{
    messages: ChatMessage[];
    runs: StoredAgentRun[];
    hasMore: boolean;
  }> {
    const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? DEFAULT_PAGE_LIMIT)), MAX_PAGE_LIMIT);
    const rows = this.ctx.storage.sql
      .exec<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages
          WHERE seq < ? ORDER BY seq DESC LIMIT ?`,
        input.beforeSeq ?? Number.MAX_SAFE_INTEGER,
        limit + 1
      )
      .toArray();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    if (page.length === 0) {
      return { messages: [], runs: [], hasMore: false };
    }
    const newest = page[0];
    const oldest = page[page.length - 1];
    // Runs that produced a message on this page, plus runs that produced none (failed before
    // posting) and started within the page's time span.
    const runRows = this.ctx.storage.sql
      .exec<AgentRunRow>(
        `SELECT * FROM agent_runs
          WHERE (reply_seq BETWEEN ? AND ?)
             OR (reply_seq IS NULL AND started_at BETWEEN ? AND ?)
          ORDER BY started_at`,
        oldest.seq,
        newest.seq,
        oldest.created_at,
        hasMore ? newest.created_at : "9999"
      )
      .toArray();
    return { messages: page.map(mapMessageRow), runs: runRows.map(mapAgentRunRow), hasMore };
  }

  /**
   * Adds the message to the recipient's notifications (one collapsed entry per chat) and pushes it
   * to their devices. Best-effort: a failure never affects the message itself.
   */
  private async pushMessageNotification(
    meta: RoomMetaRow,
    senderId: string,
    recipientId: string,
    message: ChatMessage
  ): Promise<void> {
    try {
      const sender = await this.env.DB.prepare("SELECT username FROM users WHERE id = ?1")
        .bind(senderId)
        .first<{ username: string | null }>();
      await notifyUser(this.env, {
        userId: recipientId,
        type: "chat",
        title: sender?.username ? `@${sender.username}` : "New message",
        body: truncatePreview(message.text),
        url: `/chat/${meta.conversation_id}`,
        groupKey: chatNotificationGroup(meta.conversation_id),
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat_push_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  /** Fills in the reactions of a page of messages. */
  private attachReactions(messages: ChatMessage[]): ChatMessage[] {
    if (messages.length === 0) {
      return messages;
    }
    const seqs = messages.map((message) => message.seq);
    const bySeq = new Map(
      this.ctx.storage.sql
        .exec<ReactionRow>(
          "SELECT seq, message_id, reactions, rev FROM message_reactions WHERE seq BETWEEN ? AND ?",
          Math.min(...seqs),
          Math.max(...seqs)
        )
        .toArray()
        .map((row) => [row.seq, row])
    );
    return messages.map((message) => {
      const row = bySeq.get(message.seq);
      return row
        ? {
            ...message,
            reactions: JSON.parse(row.reactions) as MessageReaction[],
            reactionsRev: row.rev,
          }
        : message;
    });
  }

  private reactionsOfSync(seq: number): MessageReaction[] {
    const row = this.ctx.storage.sql
      .exec<{ reactions: string }>("SELECT reactions FROM message_reactions WHERE seq = ?", seq)
      .toArray()[0];
    return row ? (JSON.parse(row.reactions) as MessageReaction[]) : [];
  }

  /** Changes one person's reaction on a message. Call inside `transactionSync`. */
  private changeReactionSync(
    seq: number,
    messageId: string,
    userId: string,
    emoji: string,
    active: boolean
  ): MessageReactionUpdate & { changed: boolean } {
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<ReactionRow>(
        "SELECT seq, message_id, reactions, rev FROM message_reactions WHERE seq = ?",
        seq
      )
      .toArray()[0];
    const current = row ? (JSON.parse(row.reactions) as MessageReaction[]) : [];
    const reactions = withReaction(current, userId, emoji, active);
    if (reactions === current) {
      return { messageId, reactions, reactionsRev: row?.rev ?? 0, changed: false };
    }
    return this.writeReactionsSync(seq, messageId, reactions);
  }

  private writeReactionsSync(
    seq: number,
    messageId: string,
    reactions: MessageReaction[]
  ): MessageReactionUpdate & { changed: boolean } {
    const sql = this.ctx.storage.sql;
    const { rev } = sql
      .exec<{ rev: number }>(
        `INSERT INTO message_reactions (seq, message_id, reactions, rev)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(rev), 0) + 1 FROM message_reactions))
         ON CONFLICT(seq) DO UPDATE SET reactions = excluded.reactions, rev = excluded.rev
         RETURNING rev`,
        seq,
        messageId,
        JSON.stringify(reactions)
      )
      .one();
    return { messageId, reactions, reactionsRev: rev, changed: true };
  }

  /**
   * Adds or removes a participant's emoji on any message in the chat, their own included. It does
   * not touch the preview, unread counts or notifications, so it costs no D1 write.
   */
  async setReaction(input: {
    userId: string;
    messageId: string;
    emoji: string;
    active: boolean;
  }): Promise<SetReactionResult> {
    const meta = this.getMeta();
    if (!meta || (input.userId !== meta.user_a_id && input.userId !== meta.user_b_id)) {
      return { ok: false, status: 403, error: "Not a participant in this chat" };
    }
    if (!this.checkBurstRateLimit(`react:${input.userId}`)) {
      return {
        ok: false,
        status: 429,
        error: "You are reacting too quickly. Please wait a moment.",
      };
    }

    const outcome = this.ctx.storage.transactionSync(() => {
      const message = this.ctx.storage.sql
        .exec<{ seq: number }>("SELECT seq FROM messages WHERE id = ?", input.messageId)
        .toArray()[0];
      if (!message) {
        return null;
      }
      const post = this.ctx.storage.sql
        .exec<ReminderPostRow>(
          "SELECT message_id, reminder_id, occurrence, not_yet_answered FROM reminder_posts WHERE message_id = ?",
          input.messageId
        )
        .toArray()[0];
      const before = this.reactionsOfSync(message.seq);
      let update = this.changeReactionSync(
        message.seq,
        input.messageId,
        input.userId,
        input.emoji,
        input.active
      );
      // On a reminder, 👍 and 👎 are one answer: giving one takes back the other.
      const opposite = post && input.active ? OPPOSITE_ANSWER[withoutSkinTone(input.emoji)] : null;
      if (opposite) {
        for (const item of update.reactions) {
          if (withoutSkinTone(item.emoji) === opposite && item.userIds.includes(input.userId)) {
            const next = this.changeReactionSync(
              message.seq,
              input.messageId,
              input.userId,
              item.emoji,
              false
            );
            update = { ...next, changed: true };
          }
        }
      }
      return { update, before, post, seq: message.seq };
    });
    if (!outcome) {
      return { ok: false, status: 404, error: "Message not found" };
    }

    const { changed, ...update } = outcome.update;
    if (changed) {
      this.broadcast({ type: "message.reactions", ...update });
    }
    if (changed && outcome.post) {
      try {
        await this.answerReminder(meta, input.userId, outcome.post, outcome.before, update.reactions);
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "chat_reminder_answer_failed",
            message: error instanceof Error ? error.message : "unknown_error",
          })
        );
        // A 👍 that was not saved must not look like it was.
        const { changed: _changed, ...restored } = this.writeReactionsSync(
          outcome.seq,
          input.messageId,
          outcome.before
        );
        this.broadcast({ type: "message.reactions", ...restored });
        return { ok: false, status: 503, error: "Could not update the reminder. Please try again." };
      }
    }
    return { ok: true, reactions: update.reactions, reactionsRev: update.reactionsRev };
  }

  /** Turns a change of the owner's 👍 / 👎 on a reminder's message into the reminder's outcome. */
  private async answerReminder(
    meta: RoomMetaRow,
    userId: string,
    post: ReminderPostRow,
    before: MessageReaction[],
    after: MessageReaction[]
  ): Promise<void> {
    const agentId = await this.getAgentUserId(meta);
    if (!agentId || userId === agentId) {
      return;
    }
    const has = (reactions: MessageReaction[], emoji: string) =>
      reactions.some(
        (item) => withoutSkinTone(item.emoji) === emoji && item.userIds.includes(userId)
      );
    const target = { id: post.reminder_id, userId, occurrence: post.occurrence };
    const now = new Date();

    if (has(after, DONE_EMOJI)) {
      if (!has(before, DONE_EMOJI)) {
        await markReminderDone(this.env.DB, target, now);
      }
      return;
    }
    if (has(after, NOT_YET_EMOJI) && !has(before, NOT_YET_EMOJI)) {
      const waiting = await keepReminderWaiting(this.env.DB, target, now);
      // Said once per message, so tapping 👎 on and off does not fill the chat.
      if (!waiting || post.not_yet_answered) {
        return;
      }
      this.ctx.storage.sql.exec(
        "UPDATE reminder_posts SET not_yet_answered = 1 WHERE message_id = ?",
        post.message_id
      );
      const { row, timeZone } = waiting;
      const when = row.follow_up_at
        ? `I'll remind you again ${describeFollowUp(row.follow_up_at, now, timeZone)}`
        : `I'll remind you next time, ${describeFollowUp(row.remind_at, now, timeZone)}`;
      const sent = await this.sendMessage({
        senderId: agentId,
        text: `OK, not done yet. ${when}. Want another time? Just tell me.`,
        links: [{ type: "reminder", id: row.id, title: row.title }],
      });
      if (!sent.ok) {
        console.error(JSON.stringify({ event: "chat_reminder_reply_failed", code: sent.code }));
      }
      return;
    }
    // 👍 taken back: open again, unless another message about the same time still has one.
    if (has(before, DONE_EMOJI) && !this.hasDoneReaction(userId, post, has)) {
      await keepReminderWaiting(this.env.DB, target, now);
    }
  }

  private hasDoneReaction(
    userId: string,
    post: ReminderPostRow,
    has: (reactions: MessageReaction[], emoji: string) => boolean
  ): boolean {
    return this.ctx.storage.sql
      .exec<{ reactions: string }>(
        `SELECT r.reactions FROM reminder_posts p JOIN message_reactions r ON r.message_id = p.message_id
          WHERE p.reminder_id = ? AND p.occurrence = ?`,
        post.reminder_id,
        post.occurrence
      )
      .toArray()
      .some((row) => has(JSON.parse(row.reactions) as MessageReaction[], DONE_EMOJI));
  }

  private checkBurstRateLimit(key: string): boolean {
    const now = Date.now();
    const cutoff = now - SEND_RATE_LIMIT_WINDOW_MS;
    const history = (this.sendTimestamps.get(key) ?? []).filter((ts) => ts > cutoff);
    if (history.length >= SEND_RATE_LIMIT_COUNT) {
      this.sendTimestamps.set(key, history);
      return false;
    }
    history.push(now);
    this.sendTimestamps.set(key, history);
    return true;
  }

  private broadcast(event: RoomServerEvent): void {
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close(1011, "Delivery failed");
        } catch {
          // Ignore already-closed sockets
        }
      }
    }
  }

  private sendToSocket(ws: WebSocket, event: RoomServerEvent): void {
    try {
      ws.send(JSON.stringify(event));
    } catch {
      try {
        ws.close(1011, "Delivery failed");
      } catch {
        // Ignore already-closed sockets
      }
    }
  }

  async initRoom(conversationId: string, userAId: string, userBId: string): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.ensureMetaSync(conversationId, userAId, userBId);
    });
  }

  async getMessages(input: {
    userId: string;
    conversationId?: string;
    userAId?: string;
    userBId?: string;
    beforeSeq?: number;
    afterSeq?: number;
    limit?: number;
  }): Promise<MessagePageResult> {
    const limit = Math.min(
      Math.max(1, Math.trunc(input.limit ?? DEFAULT_PAGE_LIMIT)),
      MAX_PAGE_LIMIT
    );

    if (!this.getMeta() && input.conversationId && input.userAId && input.userBId) {
      this.ctx.storage.transactionSync(() => {
        this.ensureMetaSync(input.conversationId!, input.userAId!, input.userBId!);
      });
    }

    await this.healD1IfDirty(this.getMeta());

    const { myReadSeq, peerReadSeq } = this.getReadWatermarks(input.userId);

    if (input.afterSeq !== undefined) {
      // Catch-up in ascending order so long offline gaps page forward cleanly without holes,
      // then return newest-first to match the standard page order.
      const rows = this.ctx.storage.sql
        .exec<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS}
           FROM messages
           WHERE seq > ?
           ORDER BY seq ASC
           LIMIT ?`,
          input.afterSeq,
          limit + 1
        )
        .toArray();
      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      slice.reverse();
      return {
        messages: this.attachReactions(slice.map(mapMessageRow)),
        hasMore,
        myReadSeq,
        peerReadSeq,
      };
    }

    const rows =
      input.beforeSeq !== undefined
        ? this.ctx.storage.sql
            .exec<MessageRow>(
              `SELECT ${MESSAGE_COLUMNS}
               FROM messages
               WHERE seq < ?
               ORDER BY seq DESC
               LIMIT ?`,
              input.beforeSeq,
              limit + 1
            )
            .toArray()
        : this.ctx.storage.sql
            .exec<MessageRow>(
              `SELECT ${MESSAGE_COLUMNS}
               FROM messages
               ORDER BY seq DESC
               LIMIT ?`,
              limit + 1
            )
            .toArray();

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;

    return {
      messages: this.attachReactions(slice.map(mapMessageRow)),
      hasMore,
      myReadSeq,
      peerReadSeq,
    };
  }

  async sendMessage(input: {
    senderId: string;
    text: string;
    clientId?: string | null;
    conversationId?: string;
    userAId?: string;
    userBId?: string;
    /** A recording already stored in R2; the caller deletes it if the message is not created. */
    voice?: Pick<StoredVoice, "key" | "mime" | "bytes" | "duration" | "waveform">;
    /** Notes and reminders an agent's message is about, which the app links to. */
    links?: MessageLink[];
    /** On an agent's reply: the newest message it answers. Storing it settles the owed reply. */
    answersSeq?: number;
  }): Promise<SendMessageResult> {
    const validated = validateChatMessageInput({
      text: input.voice ? VOICE_MESSAGE_TEXT : input.text,
      clientId: input.clientId ?? undefined,
    });
    if (!validated.ok) {
      return { ok: false, status: 400, code: "invalid_message", error: validated.error };
    }

    let meta = this.getMeta();
    if (!meta && input.conversationId && input.userAId && input.userBId) {
      meta = this.ctx.storage.transactionSync(() =>
        this.ensureMetaSync(input.conversationId!, input.userAId!, input.userBId!)
      );
    }
    if (!meta || (input.senderId !== meta.user_a_id && input.senderId !== meta.user_b_id)) {
      return { ok: false, status: 403, code: "forbidden", error: "Not a participant in this chat" };
    }

    if (!this.checkBurstRateLimit(input.senderId)) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: "You are sending messages too quickly. Please wait a moment.",
      };
    }

    const activeMeta = meta;
    // Only an agent needs the words: recordings between people are never sent to an AI provider.
    const voice: StoredVoice | null = input.voice
      ? {
          ...input.voice,
          transcription: null,
          transcriptionStatus: (await this.getAgentUserId(activeMeta)) ? "pending" : null,
        }
      : null;
    const links = input.links?.length ? input.links : null;
    const nowIso = new Date().toISOString();

    const outcome = this.ctx.storage.transactionSync(() => {
      if (validated.clientId) {
        const existing = this.ctx.storage.sql
          .exec<MessageRow>(
            `SELECT ${MESSAGE_COLUMNS}
             FROM messages
             WHERE sender_id = ? AND client_id = ?`,
            input.senderId,
            validated.clientId
          )
          .toArray()[0];

        if (existing) {
          const { myReadSeq, peerReadSeq } = this.getReadWatermarks(input.senderId);
          return {
            duplicate: true as const,
            message: this.attachReactions([mapMessageRow(existing)])[0],
            myReadSeq,
            peerReadSeq,
          };
        }
      }

      const id = crypto.randomUUID();
      const inserted = this.ctx.storage.sql
        .exec<{ seq: number }>(
          `INSERT INTO messages (id, client_id, sender_id, text, created_at, audio, links, answers_seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING seq`,
          id,
          validated.clientId,
          input.senderId,
          validated.text,
          nowIso,
          voice ? JSON.stringify(voice) : null,
          links ? JSON.stringify(links) : null,
          input.answersSeq ?? null
        )
        .one();
      if (input.answersSeq !== undefined) {
        this.finishPendingReply(input.answersSeq);
      }

      // Sending a message advances the sender's own read watermark to at least this seq.
      this.ctx.storage.sql.exec(
        `UPDATE participants
         SET read_seq = MAX(read_seq, ?), read_at = ?
         WHERE user_id = ?`,
        inserted.seq,
        nowIso,
        input.senderId
      );

      const message: ChatMessage = {
        id,
        seq: inserted.seq,
        clientId: validated.clientId,
        senderId: input.senderId,
        text: validated.text,
        createdAt: nowIso,
        reactions: [],
        reactionsRev: 0,
        ...(voice ? { audio: toVoiceMessage(voice) } : {}),
        ...(links ? { links } : {}),
      };

      const snapshot = this.buildSnapshotSync(activeMeta, true);
      const isUserA = input.senderId === activeMeta.user_a_id;
      return {
        duplicate: false as const,
        message,
        snapshot,
        myReadSeq: isUserA ? snapshot.userAReadSeq : snapshot.userBReadSeq,
        peerReadSeq: isUserA ? snapshot.userBReadSeq : snapshot.userAReadSeq,
      };
    });

    if (outcome.duplicate) {
      return {
        ok: true,
        duplicate: true,
        message: outcome.message,
        myReadSeq: outcome.myReadSeq,
        peerReadSeq: outcome.peerReadSeq,
      };
    }

    // 1. Live room broadcast to all connected devices of both participants.
    this.broadcast({ type: "message.created", message: outcome.message });

    // 2. Persist the versioned conversation summary to D1 and notify both users' inboxes.
    await this.syncD1(activeMeta, outcome.snapshot);
    await this.notifyInboxes(activeMeta, outcome.snapshot, (state) => ({
      type: "conversation.updated",
      updatedAt: outcome.message.createdAt,
      ...state,
    }));

    // 3. An agent answers messages sent to it; otherwise push a notification when the recipient
    // has no device in this room right now.
    const recipientId =
      input.senderId === activeMeta.user_a_id ? activeMeta.user_b_id : activeMeta.user_a_id;
    if (recipientId === (await this.getAgentUserId(activeMeta))) {
      await this.scheduleAgentReply(outcome.message.seq);
    } else if (this.ctx.getWebSockets(`user:${recipientId}`).length === 0) {
      this.ctx.waitUntil(
        this.pushMessageNotification(activeMeta, input.senderId, recipientId, outcome.message)
      );
    }

    return {
      ok: true,
      duplicate: false,
      message: outcome.message,
      myReadSeq: outcome.myReadSeq,
      peerReadSeq: outcome.peerReadSeq,
    };
  }

  /**
   * Deletes one message for both participants. People can delete what they sent; in an agent chat
   * the owner can also delete the agent's messages. The text is removed everywhere it was copied:
   * this log, the D1 preview, the recipient's notification and the agent's run traces.
   */
  async deleteMessage(input: { userId: string; messageId: string }): Promise<DeleteMessageResult> {
    const meta = this.getMeta();
    if (!meta || (input.userId !== meta.user_a_id && input.userId !== meta.user_b_id)) {
      return { ok: false, status: 403, error: "Not a participant in this chat" };
    }
    if (!this.checkBurstRateLimit(`delete:${input.userId}`)) {
      return {
        ok: false,
        status: 429,
        error: "You are deleting messages too quickly. Please wait a moment.",
      };
    }

    const agentId = await this.getAgentUserId(meta);
    const sql = this.ctx.storage.sql;

    const outcome = this.ctx.storage.transactionSync(() => {
      const row = sql
        .exec<MessageRow>(
          `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`,
          input.messageId
        )
        .toArray()[0];
      if (!row) {
        return { status: 404 as const };
      }
      if (row.sender_id !== input.userId && row.sender_id !== agentId) {
        return { status: 403 as const };
      }

      sql.exec("DELETE FROM messages WHERE seq = ?", row.seq);
      sql.exec("DELETE FROM message_reactions WHERE seq = ?", row.seq);
      sql.exec("DELETE FROM reminder_posts WHERE message_id = ?", row.id);
      sql.exec("INSERT OR IGNORE INTO deleted_messages (message_id) VALUES (?)", row.id);
      sql.exec(
        "DELETE FROM deleted_messages WHERE n <= (SELECT MAX(n) FROM deleted_messages) - ?",
        DELETED_MESSAGE_LIMIT
      );

      if (agentId) {
        const runs = sql
          .exec<{ id: string; steps: string }>(
            "SELECT id, steps FROM agent_runs WHERE reply_seq = ?1 OR answered_seq = ?1",
            row.seq
          )
          .toArray();
        for (const run of runs) {
          sql.exec("UPDATE agent_runs SET steps = ? WHERE id = ?", redactRunSteps(run.steps), run.id);
        }
        // Nothing left to answer: drop the reply the agent still owes.
        sql.exec(
          `DELETE FROM agent_pending WHERE NOT EXISTS (
             SELECT 1 FROM messages WHERE sender_id != ?1
               AND seq >= COALESCE(agent_pending.first_seq, agent_pending.after_seq))`,
          agentId
        );
      }

      return { status: 200 as const, row, snapshot: this.buildSnapshotSync(meta, true) };
    });

    if (outcome.status === 404) {
      return { ok: false, status: 404, error: "Message not found" };
    }
    if (outcome.status === 403) {
      return { ok: false, status: 403, error: "You can only delete messages you sent" };
    }

    const { row, snapshot } = outcome;
    if (row.audio) {
      this.ctx.waitUntil(
        deleteAssetObjects(this.env.NOTE_FILES, [(JSON.parse(row.audio) as StoredVoice).key])
      );
    }
    this.broadcast({ type: "message.deleted", messageId: row.id });
    await this.syncD1(meta, snapshot);
    await this.notifyInboxes(meta, snapshot, (state) => ({
      type: "conversation.updated",
      updatedAt: snapshot.lastMessage?.createdAt ?? new Date().toISOString(),
      ...state,
    }));

    const recipientId = row.sender_id === meta.user_a_id ? meta.user_b_id : meta.user_a_id;
    if (recipientId !== agentId) {
      await this.retractMessageNotification(meta, recipientId, row.text);
    }
    return { ok: true };
  }

  /** Removes a deleted message's text from the recipient's notifications. Best-effort. */
  private async retractMessageNotification(
    meta: RoomMetaRow,
    recipientId: string,
    text: string
  ): Promise<void> {
    const { myReadSeq } = this.getReadWatermarks(recipientId);
    const newestUnread = this.ctx.storage.sql
      .exec<{ text: string }>(
        "SELECT text FROM messages WHERE sender_id != ? AND seq > ? ORDER BY seq DESC LIMIT 1",
        recipientId,
        myReadSeq
      )
      .toArray()[0];
    try {
      await retractNotification(this.env.DB, {
        userId: recipientId,
        groupKey: chatNotificationGroup(meta.conversation_id),
        body: truncatePreview(text),
        replacement: newestUnread
          ? {
              body: truncatePreview(newestUnread.text),
              count: this.countUnreadForUser(recipientId, myReadSeq),
            }
          : null,
      });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "chat_notification_retract_failed",
          message: error instanceof Error ? error.message : "unknown_error",
        })
      );
    }
  }

  /**
   * Posts a message as this room's agent without a model call (used by the reminders cron). Only
   * the agent that belongs to this room can post; the owner is pushed like for any agent message.
   */
  async postAgentMessage(input: {
    agentUserId: string;
    text: string;
    /** The reminder being delivered; `occurrence` is its `last_sent_at`. */
    reminder?: { id: string; title: string; occurrence: string };
  }): Promise<SendMessageResult> {
    const meta = this.getMeta();
    if (!meta || (await this.getAgentUserId(meta)) !== input.agentUserId) {
      return { ok: false, status: 403, code: "forbidden", error: "Not this room's agent" };
    }
    const started = Date.now();
    const result = await this.sendMessage({
      senderId: input.agentUserId,
      text: input.text,
      links: input.reminder && [
        { type: "reminder", id: input.reminder.id, title: input.reminder.title },
      ],
    });
    if (input.reminder && result.ok) {
      this.askForAnswer(input.agentUserId, result.message, input.reminder);
    }
    if (input.reminder) {
      this.saveAgentRun(input.agentUserId, {
        id: crypto.randomUUID(),
        trigger: "reminder",
        startedAt: new Date(started).toISOString(),
        durationMs: Date.now() - started,
        answeredSeq: null,
        replySeq: result.ok ? result.message.seq : null,
        outcome: result.ok ? "ok" : "error",
        error: result.ok ? null : result.error,
        modelCalls: 0,
        toolCalls: 0,
        steps: [{ kind: "reminder", reminderId: input.reminder.id, title: input.reminder.title }],
      });
    }
    return result;
  }

  /** Links a reminder's message to it and puts 👍 and 👎 on it, so the owner answers with a tap. */
  private askForAnswer(
    agentUserId: string,
    message: ChatMessage,
    reminder: { id: string; occurrence: string }
  ): void {
    const update = this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO reminder_posts (message_id, reminder_id, occurrence) VALUES (?, ?, ?)",
        message.id,
        reminder.id,
        reminder.occurrence
      );
      this.changeReactionSync(message.seq, message.id, agentUserId, DONE_EMOJI, true);
      return this.changeReactionSync(message.seq, message.id, agentUserId, NOT_YET_EMOJI, true);
    });
    const { changed: _changed, ...state } = update;
    this.broadcast({ type: "message.reactions", ...state });
  }

  /** Where a voice message's recording is, for the route that serves it (it checks membership). */
  async getVoice(messageId: string): Promise<{ key: string; mime: string } | null> {
    const row = this.ctx.storage.sql
      .exec<{ audio: string | null }>("SELECT audio FROM messages WHERE id = ?", messageId)
      .toArray()[0];
    if (!row?.audio) {
      return null;
    }
    const { key, mime } = JSON.parse(row.audio) as StoredVoice;
    return { key, mime };
  }

  async markRead(input: {
    userId: string;
    readSeq: number;
    conversationId?: string;
    userAId?: string;
    userBId?: string;
  }): Promise<MarkReadResult> {
    const validated = validateMarkReadInput({ readSeq: input.readSeq });
    if (!validated.ok) {
      return { ok: false, status: 400, error: validated.error };
    }

    let meta = this.getMeta();
    if (!meta && input.conversationId && input.userAId && input.userBId) {
      meta = this.ctx.storage.transactionSync(() =>
        this.ensureMetaSync(input.conversationId!, input.userAId!, input.userBId!)
      );
    }
    if (!meta || (input.userId !== meta.user_a_id && input.userId !== meta.user_b_id)) {
      return { ok: false, status: 403, error: "Not a participant in this chat" };
    }

    const activeMeta = meta;
    const readAt = new Date().toISOString();

    const outcome = this.ctx.storage.transactionSync(() => {
      const maxSeqRow = this.ctx.storage.sql
        .exec<{ max_seq: number }>("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages")
        .one();
      const clampedTarget = Math.min(validated.readSeq, maxSeqRow.max_seq);

      const currentRow = this.ctx.storage.sql
        .exec<ParticipantRow>(
          "SELECT user_id, read_seq, read_at FROM participants WHERE user_id = ?",
          input.userId
        )
        .toArray()[0];

      const previousReadSeq = currentRow?.read_seq ?? 0;
      const nextReadSeq = Math.max(previousReadSeq, clampedTarget);

      if (nextReadSeq > previousReadSeq) {
        this.ctx.storage.sql.exec(
          "UPDATE participants SET read_seq = ?, read_at = ? WHERE user_id = ?",
          nextReadSeq,
          readAt,
          input.userId
        );
      }

      const unreadCount = this.countUnreadForUser(input.userId, nextReadSeq);
      const changed = nextReadSeq > previousReadSeq;
      return {
        changed,
        readSeq: nextReadSeq,
        unreadCount,
        snapshot: changed ? this.buildSnapshotSync(activeMeta, true) : null,
      };
    });

    if (outcome.changed) {
      this.broadcast({
        type: "read.updated",
        userId: input.userId,
        readSeq: outcome.readSeq,
        readAt,
      });

      const snapshot = outcome.snapshot!;
      await this.syncD1(activeMeta, snapshot);
      await this.notifyInboxes(activeMeta, snapshot, (state) => ({
        type: "conversation.read",
        userId: input.userId,
        readSeq: outcome.readSeq,
        ...state,
      }));
      // Reading the whole chat also clears its entry in the notifications list.
      if (outcome.unreadCount === 0) {
        this.ctx.waitUntil(
          markNotificationGroupRead(
            this.env.DB,
            input.userId,
            chatNotificationGroup(activeMeta.conversation_id)
          ).catch((error: unknown) =>
            console.error(
              JSON.stringify({
                event: "chat_notification_read_failed",
                message: error instanceof Error ? error.message : "unknown_error",
              })
            )
          )
        );
      }
    } else {
      await this.healD1IfDirty(activeMeta);
    }

    return {
      ok: true,
      readSeq: outcome.readSeq,
      unreadCount: outcome.unreadCount,
    };
  }

  async purgeRoom(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, "Conversation deleted");
      } catch {
        // Ignore already-closed sockets
      }
    }
    this.sendTimestamps.clear();
    const recordings = this.ctx.storage.sql
      .exec<{ audio: string }>("SELECT audio FROM messages WHERE audio IS NOT NULL")
      .toArray()
      .map((row) => (JSON.parse(row.audio) as StoredVoice).key);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await deleteAssetObjects(this.env.NOTE_FILES, recordings);
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const userId = request.headers.get("X-Chat-User-Id");
    const conversationId = request.headers.get("X-Chat-Conversation-Id");
    const userAId = request.headers.get("X-Chat-User-A");
    const userBId = request.headers.get("X-Chat-User-B");

    if (!userId || !conversationId || !userAId || !userBId) {
      return new Response("Missing authenticated room context", { status: 401 });
    }

    // Ensure room metadata exists and heal any dirty D1 state BEFORE capturing `lastSeq` and
    // accepting the socket, so no message can arrive during the async D1 write between `lastSeq`
    // and `acceptWebSocket`.
    const meta = this.ctx.storage.transactionSync(() =>
      this.ensureMetaSync(conversationId, userAId, userBId)
    );
    await this.healD1IfDirty(meta);

    const { myReadSeq, peerReadSeq, lastSeq, deletedMessageIds, reactionUpdates, voiceUpdates } = this.ctx.storage.transactionSync(() => {
      const watermarks = this.getReadWatermarks(userId);
      const maxSeqRow = this.ctx.storage.sql
        .exec<{ max_seq: number }>("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages")
        .one();
      return {
        myReadSeq: watermarks.myReadSeq,
        peerReadSeq: watermarks.peerReadSeq,
        lastSeq: maxSeqRow.max_seq,
        deletedMessageIds: this.ctx.storage.sql
          .exec<{ message_id: string }>("SELECT message_id FROM deleted_messages ORDER BY n DESC")
          .toArray()
          .map((row) => row.message_id),
        reactionUpdates: this.ctx.storage.sql
          .exec<ReactionRow>(
            "SELECT seq, message_id, reactions, rev FROM message_reactions ORDER BY rev DESC LIMIT ?",
            REACTION_CATCH_UP_LIMIT
          )
          .toArray()
          .map(
            (row): MessageReactionUpdate => ({
              messageId: row.message_id,
              reactions: JSON.parse(row.reactions) as MessageReaction[],
              reactionsRev: row.rev,
            })
          ),
        voiceUpdates: this.ctx.storage.sql
          .exec<{ id: string; audio: string }>(
            "SELECT id, audio FROM messages WHERE audio IS NOT NULL ORDER BY seq DESC LIMIT ?",
            VOICE_CATCH_UP_LIMIT
          )
          .toArray()
          .map(
            (row): VoiceUpdate => ({
              messageId: row.id,
              audio: toVoiceMessage(JSON.parse(row.audio) as StoredVoice),
            })
          )
          .filter(({ audio }: { audio: VoiceMessage }) => audio.transcriptionStatus !== null),
      };
    });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server, [`user:${userId}`]);
    const attachment: RoomSocketAttachment = { userId, conversationId };
    server.serializeAttachment(attachment);

    this.sendToSocket(server, {
      type: "room.ready",
      myReadSeq,
      peerReadSeq,
      lastSeq,
      deletedMessageIds,
      reactionUpdates,
      voiceUpdates,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as RoomSocketAttachment | null;
    if (!attachment?.userId) {
      ws.close(1008, "Unauthenticated socket");
      return;
    }

    if (typeof raw !== "string") {
      this.sendToSocket(ws, {
        type: "error",
        code: "invalid_payload",
        message: "Text JSON frames are required",
      });
      return;
    }

    if (new TextEncoder().encode(raw).byteLength > MAX_CHAT_BODY_BYTES) {
      this.sendToSocket(ws, {
        type: "error",
        code: "payload_too_large",
        message: "Message payload is too large",
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.sendToSocket(ws, {
        type: "error",
        code: "invalid_json",
        message: "Invalid JSON payload",
      });
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.sendToSocket(ws, {
        type: "error",
        code: "invalid_payload",
        message: "Payload must be a JSON object",
      });
      return;
    }

    const record = parsed as Record<string, unknown>;
    const eventType = record.type;

    if (eventType === "message.send") {
      const clientId = typeof record.clientId === "string" ? record.clientId : undefined;
      const result = await this.sendMessage({
        senderId: attachment.userId,
        text: typeof record.text === "string" ? record.text : "",
        clientId,
      });

      if (!result.ok) {
        this.sendToSocket(ws, {
          type: "error",
          code: result.code,
          message: result.error,
          clientId,
        });
      } else if (result.duplicate) {
        // Retry hit idempotency cache: echo the persisted message back to this socket so
        // the sender's pending bubble resolves cleanly without re-broadcasting.
        this.sendToSocket(ws, {
          type: "message.created",
          message: result.message,
        });
      }
      return;
    }

    if (eventType === "read.mark") {
      const result = await this.markRead({
        userId: attachment.userId,
        readSeq: typeof record.readSeq === "number" ? record.readSeq : -1,
      });
      if (!result.ok) {
        this.sendToSocket(ws, {
          type: "error",
          code: "invalid_read",
          message: result.error,
        });
      }
      return;
    }

    this.sendToSocket(ws, {
      type: "error",
      code: "unknown_event",
      message: "Unsupported event type",
    });
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore already-closed sockets
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "Socket error");
    } catch {
      // Ignore already-closed sockets
    }
  }
}
