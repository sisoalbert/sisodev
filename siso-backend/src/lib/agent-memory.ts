/**
 * Agent memory (`agents.memory_md`, docs/agents.md): durable facts about the owner, one Markdown
 * bullet per line. The agent appends and removes single bullets with its tools (never rewriting
 * the whole note, which small models do badly), and the owner can edit the text in the app.
 *
 * Tool-written bullets look like `- [k3f9a2] 2026-12-19: Prefers sci-fi books`. Lines in any other
 * form (owner edits) are kept as they are and shown to the agent too.
 */

/** Hard cap on the whole note, enforced on every write. */
export const MAX_MEMORY_LENGTH = 4000;
/** One saved fact is a short line. */
export const MAX_MEMORY_FACT_LENGTH = 280;

const BULLET_REGEX = /^- \[([a-z0-9]{1,12})\] (\d{4}-\d{2}-\d{2}): (.*)$/;

export type MemoryFact = { id: string; date: string; text: string };

/** One line of plain text: control characters and line breaks become spaces. */
function oneLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The tool-written facts in a memory note. */
export function parseMemory(memory: string): MemoryFact[] {
  const facts: MemoryFact[] = [];
  for (const line of memory.split("\n")) {
    const match = BULLET_REGEX.exec(line);
    if (match) {
      facts.push({ id: match[1], date: match[2], text: match[3] });
    }
  }
  return facts;
}

function newFactId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 6);
}

function normalise(text: string): string {
  return oneLine(text).toLowerCase().replace(/[.!]+$/, "");
}

export type MemoryChange =
  | { ok: true; memory: string; changed: boolean; message: string; id?: string }
  | { ok: false; error: string };

/** Appends one dated fact. Duplicates are skipped; a note over the cap is refused. */
export function addMemoryFact(memory: string, text: string, now: Date): MemoryChange {
  const fact = oneLine(text).replace(/^[-*•]\s*/, "");
  if (fact.length === 0) {
    return { ok: false, error: "The fact to remember is empty" };
  }
  if (fact.length > MAX_MEMORY_FACT_LENGTH) {
    return {
      ok: false,
      error: `Keep a fact under ${MAX_MEMORY_FACT_LENGTH} characters; save the key point only`,
    };
  }

  const wanted = normalise(fact);
  const existing = parseMemory(memory).find((item) => normalise(item.text) === wanted);
  if (existing || memory.split("\n").some((line) => normalise(line.replace(/^[-*•]\s*/, "")) === wanted)) {
    return { ok: true, memory, changed: false, message: "Already in memory.", id: existing?.id };
  }

  const id = newFactId();
  const line = `- [${id}] ${now.toISOString().slice(0, 10)}: ${fact}`;
  const next = memory.trim() ? `${memory.trimEnd()}\n${line}` : line;
  if (next.length > MAX_MEMORY_LENGTH) {
    return {
      ok: false,
      error:
        "Memory is full. Ask the owner which facts to forget (remove_memory) before saving more.",
    };
  }
  return { ok: true, memory: next, changed: true, message: `Remembered: ${fact}`, id };
}

/** Removes the fact with this id. */
export function removeMemoryFact(memory: string, id: string): MemoryChange {
  const lines = memory.split("\n");
  const index = lines.findIndex((line) => BULLET_REGEX.exec(line)?.[1] === id);
  if (index === -1) {
    return { ok: false, error: "No memory with that id" };
  }
  const removed = BULLET_REGEX.exec(lines[index])![3];
  lines.splice(index, 1);
  return { ok: true, memory: lines.join("\n").trim(), changed: true, message: `Forgot: ${removed}` };
}

/** Cleans memory text the owner typed in the app. */
export function validateMemoryInput(
  value: unknown
): { ok: true; memory: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "memory must be a string" };
  }
  const memory = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (memory.length > MAX_MEMORY_LENGTH) {
    return { ok: false, error: `Memory must be at most ${MAX_MEMORY_LENGTH} characters` };
  }
  return { ok: true, memory };
}

export async function loadAgentMemory(
  db: D1Database,
  ownerId: string,
  agentUserId: string
): Promise<string | null> {
  const row = await db
    .prepare("SELECT memory_md FROM agents WHERE user_id = ?1 AND owner_id = ?2")
    .bind(agentUserId, ownerId)
    .first<{ memory_md: string }>();
  return row ? row.memory_md : null;
}

/**
 * Applies one change to the stored note. The write only lands if the note is still what the
 * change was based on, so an edit the owner saves at the same moment is never overwritten; on a
 * clash it reads again and retries once.
 */
export async function changeAgentMemory(
  db: D1Database,
  ownerId: string,
  agentUserId: string,
  change: (memory: string) => MemoryChange
): Promise<MemoryChange> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = await loadAgentMemory(db, ownerId, agentUserId);
    if (current === null) {
      return { ok: false, error: "Agent not found" };
    }
    const result = change(current);
    if (!result.ok || !result.changed) {
      return result;
    }
    const write = await db
      .prepare(
        `UPDATE agents SET memory_md = ?4, updated_at = ?5
          WHERE user_id = ?1 AND owner_id = ?2 AND memory_md = ?3`
      )
      .bind(agentUserId, ownerId, current, result.memory, new Date().toISOString())
      .run();
    if (write.meta.changes === 1) {
      return result;
    }
  }
  return { ok: false, error: "Memory changed at the same time. Try again." };
}
