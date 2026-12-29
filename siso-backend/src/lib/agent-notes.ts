/**
 * Agent notes (docs/agents.md, "Agent notes"): Markdown notes an AI agent writes, updates and
 * deletes with its tools. Each belongs to the agent that wrote it; the owner can read and delete
 * them in the app. They are not the owner's own notes (`notes`), which agents never see.
 */
import { MAX_NOTE_TITLE_LENGTH } from "./validation.ts";

export const MAX_NOTES_PER_AGENT = 30;
/** Hard cap on one note's Markdown, enforced on every write. */
export const MAX_AGENT_NOTE_LENGTH = 10_000;
/** Start of the Markdown sent with the list; the app strips the formatting. */
const PREVIEW_LENGTH = 200;

/** Who a tool acts for. Always from the chat room, never from the model. */
export type NoteScope = { db: D1Database; ownerId: string; agentUserId: string };

export type AgentNoteRow = {
  id: string;
  title: string;
  content: string;
  revision: number;
  updated_at: string;
};

/** What the prompt lists: enough for the agent to pick a note to read. */
export type AgentNoteHeading = Pick<AgentNoteRow, "id" | "title" | "updated_at">;

type Failure = { ok: false; error: string };
type Saved = { ok: true; note: AgentNoteRow };

const COLUMNS = "id, title, content, revision, updated_at";
const NOT_FOUND = "You have no note with that id. Use an id from your notes list.";

function cleanTitle(value: string): { ok: true; title: string } | Failure {
  const title = value
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (title === "") {
    return { ok: false, error: "The note needs a title" };
  }
  return title.length > MAX_NOTE_TITLE_LENGTH
    ? { ok: false, error: `Title must be at most ${MAX_NOTE_TITLE_LENGTH} characters` }
    : { ok: true, title };
}

/** Line endings normalised and control characters (except tab and line break) removed. */
function cleanText(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, "");
}

function checkContent(value: string): { ok: true; content: string } | Failure {
  const content = value.trim();
  if (content === "") {
    return { ok: false, error: "The note would be empty. Use delete_note to remove a note." };
  }
  return content.length > MAX_AGENT_NOTE_LENGTH
    ? {
        ok: false,
        error: `A note holds at most ${MAX_AGENT_NOTE_LENGTH} characters and this would be ${content.length}. Shorten it or start another note.`,
      }
    : { ok: true, content };
}

/** This agent's notes, newest first, without their text. */
export async function listAgentNoteHeadings(scope: NoteScope): Promise<AgentNoteHeading[]> {
  const { results } = await scope.db
    .prepare(
      `SELECT id, title, updated_at FROM agent_notes
        WHERE owner_id = ?1 AND agent_user_id = ?2 ORDER BY updated_at DESC LIMIT ?3`
    )
    .bind(scope.ownerId, scope.agentUserId, MAX_NOTES_PER_AGENT)
    .all<AgentNoteHeading>();
  return results;
}

export async function readAgentNote(scope: NoteScope, id: string): Promise<Saved | Failure> {
  const note = await scope.db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_notes WHERE id = ?1 AND owner_id = ?2 AND agent_user_id = ?3`
    )
    .bind(id, scope.ownerId, scope.agentUserId)
    .first<AgentNoteRow>();
  return note ? { ok: true, note } : { ok: false, error: NOT_FOUND };
}

export async function createAgentNote(
  scope: NoteScope,
  input: { title: string; content: string },
  now: Date
): Promise<Saved | Failure> {
  const title = cleanTitle(input.title);
  if (!title.ok) {
    return title;
  }
  const content = checkContent(cleanText(input.content));
  if (!content.ok) {
    return content;
  }
  const note = await scope.db
    .prepare(
      `INSERT INTO agent_notes (id, owner_id, agent_user_id, title, content, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6
        WHERE (SELECT COUNT(*) FROM agent_notes WHERE agent_user_id = ?3) < ?7
       RETURNING ${COLUMNS}`
    )
    .bind(
      crypto.randomUUID(),
      scope.ownerId,
      scope.agentUserId,
      title.title,
      content.content,
      now.toISOString(),
      MAX_NOTES_PER_AGENT
    )
    .first<AgentNoteRow>();
  return note
    ? { ok: true, note }
    : {
        ok: false,
        error: `You already have ${MAX_NOTES_PER_AGENT} notes, the most allowed. Ask your owner which one to delete, or add to an existing one.`,
      };
}

/** At most one kind of change to the text, with or without a new title. */
export type AgentNoteChange = {
  title?: string;
  append?: string;
  find?: string;
  replace?: string;
  content?: string;
  /** The revision `content` was written from; required with it. */
  revision?: number;
};

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/** Adds Markdown at the end: a list goes on without a gap, anything else starts a new paragraph. */
function appendMarkdown(content: string, added: string): string {
  const lastLine = content.slice(content.lastIndexOf("\n") + 1);
  const gap = LIST_ITEM.test(lastLine) && LIST_ITEM.test(added) ? "\n" : "\n\n";
  return `${content}${gap}${added}`;
}

function changeText(note: AgentNoteRow, change: AgentNoteChange): { ok: true; content: string } | Failure {
  if (change.append !== undefined) {
    const added = cleanText(change.append).replace(/^\n+|\s+$/g, "");
    return added === ""
      ? { ok: false, error: "append is empty" }
      : checkContent(appendMarkdown(note.content, added));
  }
  if (change.find !== undefined) {
    const find = cleanText(change.find);
    if (find === "") {
      return { ok: false, error: "find is empty" };
    }
    if (change.replace === undefined) {
      return { ok: false, error: "Give replace together with find (an empty string removes the text)" };
    }
    const at = note.content.indexOf(find);
    if (at === -1) {
      return { ok: false, error: "find is not in the note. Use read_note and copy the text exactly." };
    }
    if (note.content.indexOf(find, at + 1) !== -1) {
      return { ok: false, error: "find is in the note more than once. Include more of the text around it." };
    }
    return checkContent(
      note.content.slice(0, at) + cleanText(change.replace) + note.content.slice(at + find.length)
    );
  }
  if (change.content !== undefined) {
    if (change.revision !== note.revision) {
      return {
        ok: false,
        error: "To replace the whole text, use read_note first and pass the revision it returns.",
      };
    }
    return checkContent(cleanText(change.content));
  }
  return { ok: true, content: note.content };
}

export async function updateAgentNote(
  scope: NoteScope,
  id: string,
  change: AgentNoteChange,
  now: Date
): Promise<Saved | Failure> {
  const kinds = [change.append, change.find, change.content].filter((value) => value !== undefined);
  if (kinds.length > 1) {
    return { ok: false, error: "Use only one of append, find or content in a call" };
  }
  if (kinds.length === 0 && change.title === undefined) {
    return { ok: false, error: "Nothing to change: give a title, append, find with replace, or content" };
  }
  const current = await readAgentNote(scope, id);
  if (!current.ok) {
    return current;
  }
  const title = change.title === undefined ? null : cleanTitle(change.title);
  if (title && !title.ok) {
    return title;
  }
  const text = changeText(current.note, change);
  if (!text.ok) {
    return text;
  }
  // Only lands on the version it was worked out from.
  const note = await scope.db
    .prepare(
      `UPDATE agent_notes SET title = ?5, content = ?6, revision = revision + 1, updated_at = ?7
        WHERE id = ?1 AND owner_id = ?2 AND agent_user_id = ?3 AND revision = ?4
        RETURNING ${COLUMNS}`
    )
    .bind(
      id,
      scope.ownerId,
      scope.agentUserId,
      current.note.revision,
      title ? title.title : current.note.title,
      text.content,
      now.toISOString()
    )
    .first<AgentNoteRow>();
  return note
    ? { ok: true, note }
    : { ok: false, error: "The note changed just now. Use read_note and try again." };
}

export async function deleteAgentNote(
  scope: NoteScope,
  id: string
): Promise<{ ok: true; title: string } | Failure> {
  const row = await scope.db
    .prepare(
      "DELETE FROM agent_notes WHERE id = ?1 AND owner_id = ?2 AND agent_user_id = ?3 RETURNING title"
    )
    .bind(id, scope.ownerId, scope.agentUserId)
    .first<{ title: string }>();
  return row ? { ok: true, title: row.title } : { ok: false, error: NOT_FOUND };
}

// ---------------------------------------------------------------------------------------------
// The owner's side (routes/agent-notes.ts)

type OwnerNoteRow = {
  id: string;
  title: string;
  text: string;
  created_at: string;
  updated_at: string;
  agent_user_id: string;
  agent_name: string;
  agent_color: string;
  agent_eyes: number;
};

function ownerColumns(text: string): string {
  return `n.id, n.title, ${text} AS text, n.created_at, n.updated_at, n.agent_user_id,
          a.name AS agent_name, a.color AS agent_color, a.eyes AS agent_eyes`;
}

function toOwnerNote(row: OwnerNoteRow) {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    agent: {
      userId: row.agent_user_id,
      name: row.agent_name,
      color: row.agent_color,
      eyes: row.agent_eyes,
    },
  };
}

/** Notes by all of the owner's agents, or by one of them, newest first. */
export async function listNotesForOwner(db: D1Database, ownerId: string, agentUserId?: string) {
  const { results } = await db
    .prepare(
      `SELECT ${ownerColumns(`substr(n.content, 1, ${PREVIEW_LENGTH})`)}
         FROM agent_notes n INNER JOIN agents a ON a.user_id = n.agent_user_id
        WHERE n.owner_id = ?1 AND (?2 IS NULL OR n.agent_user_id = ?2)
        ORDER BY n.updated_at DESC`
    )
    .bind(ownerId, agentUserId ?? null)
    .all<OwnerNoteRow>();
  return results.map((row) => ({ ...toOwnerNote(row), preview: row.text }));
}

export async function getNoteForOwner(db: D1Database, ownerId: string, id: string) {
  const row = await db
    .prepare(
      `SELECT ${ownerColumns("n.content")}
         FROM agent_notes n INNER JOIN agents a ON a.user_id = n.agent_user_id
        WHERE n.id = ?1 AND n.owner_id = ?2`
    )
    .bind(id, ownerId)
    .first<OwnerNoteRow>();
  return row ? { ...toOwnerNote(row), content: row.text } : null;
}

export async function deleteNoteForOwner(db: D1Database, ownerId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM agent_notes WHERE id = ?1 AND owner_id = ?2")
    .bind(id, ownerId)
    .run();
  return result.meta.changes > 0;
}
