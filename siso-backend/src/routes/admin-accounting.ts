import { Hono } from "hono";
import { readBoundedJson } from "../lib/validation.ts";
import { requireCsrfForCookieAuth } from "../middleware/security.ts";
import type { AppEnv } from "../types.ts";

/**
 * Admin API for the balance (docs/admin.md), mounted at /api/v1/admin/accounting behind
 * requireAdmin. Money is added by hand (`accounting_entries`); what the recorded model calls cost
 * is taken off as it is read, so there is no second copy of the spending to drift out of step.
 */

/** Newest entries returned; the totals always cover all of them. */
const MAX_ENTRIES = 100;
/** $1,000,000: far above real use, it only catches typos. */
const MAX_AMOUNT_CENTS = 100_000_000;
const MAX_NOTE_LENGTH = 200;

type EntryRow = {
  id: string;
  created_at: string;
  amount_cents: number;
  note: string;
  created_by_email: string | null;
};

/** Drops floating-point noise from summed costs; real costs are far larger than $0.000000001. */
const roundUsd = (value: number) => Math.round(value * 1e9) / 1e9;

export const adminAccountingRoutes = new Hono<AppEnv>();

/** The balance, what it is made of, and the newest entries. Amounts are in USD. */
adminAccountingRoutes.get("/", async (c) => {
  const db = c.env.DB;
  // One batch is one transaction, so a prune cannot land between the two halves of the spending.
  const [added, spent, entries] = await db.batch([
    db.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS cents, COUNT(*) AS entries FROM accounting_entries"
    ),
    db.prepare(
      `SELECT COALESCE(SUM(cost), 0) + (SELECT COALESCE(SUM(cost), 0) FROM accounting_pruned_costs) AS cost,
              COALESCE(SUM(ok = 1 AND cost IS NULL), 0) AS unknown
         FROM agent_model_calls`
    ),
    db.prepare(
      `SELECT e.id, e.created_at, e.amount_cents, e.note, u.email AS created_by_email
         FROM accounting_entries e LEFT JOIN users u ON u.id = e.created_by
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${MAX_ENTRIES}`
    ),
  ]);
  const a = added.results[0] as { cents: number; entries: number };
  const s = spent.results[0] as { cost: number; unknown: number };

  return c.json(
    {
      balance: roundUsd(a.cents / 100 - s.cost),
      added: a.cents / 100,
      spent: roundUsd(s.cost),
      /** Successful calls that reported no cost, so nothing was taken off for them. */
      callsWithoutCost: s.unknown,
      totalEntries: a.entries,
      entries: (entries.results as EntryRow[]).map((row) => ({
        id: row.id,
        createdAt: row.created_at,
        amount: row.amount_cents / 100,
        note: row.note,
        /** Null when that admin's account has been deleted. */
        addedBy: row.created_by_email,
      })),
    },
    200
  );
});

/** Adds money, or corrects a mistake with a negative amount. Whole cents, so sums stay exact. */
adminAccountingRoutes.post("/entries", requireCsrfForCookieAuth, async (c) => {
  const parsed = await readBoundedJson(c.req.raw);
  if (!parsed.ok) {
    return c.json({ error: parsed.error }, parsed.status);
  }
  const body = parsed.data as { amountCents?: unknown; note?: unknown } | null;
  const amountCents = body?.amountCents;
  if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents === 0) {
    return c.json({ error: "amountCents must be a whole number other than 0" }, 400);
  }
  if (Math.abs(amountCents) > MAX_AMOUNT_CENTS) {
    return c.json({ error: "The amount can be at most $1,000,000" }, 400);
  }
  const note = body?.note ?? "";
  if (typeof note !== "string" || note.trim().length > MAX_NOTE_LENGTH) {
    return c.json({ error: `The note can be at most ${MAX_NOTE_LENGTH} characters` }, 400);
  }

  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO accounting_entries (id, created_at, amount_cents, note, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5)`
  )
    .bind(id, new Date().toISOString(), amountCents, note.trim(), c.get("user").id)
    .run();
  return c.json({ id }, 201);
});
