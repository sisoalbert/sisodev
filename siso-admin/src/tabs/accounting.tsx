import { type FormEvent, useState } from "react";
import { type Accounting, api } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { cost, dateTime, num } from "../format.ts";

/** "5", "$5.00", "1,000.50" or "-2.5" in whole cents; null when it isn't an amount. */
function parseCents(input: string): number | null {
  const match = /^(-?)\$?(\d+|\d{1,3}(?:,\d{3})+)?(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match || (match[2] === undefined && match[3] === undefined)) return null;
  const cents = Number((match[2] ?? "0").replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return match[1] ? -cents : cents;
}

/** Money added by hand, less what the AI agents' model calls cost. */
export function AccountingTab() {
  const { data, error, loading, reload } = useAsync(() => api<Accounting>("/admin/accounting"), []);

  return (
    <>
      <PageHeader
        title="Accounting"
        subtitle="Money you add, less what the AI agents' model calls cost"
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            Refresh
          </button>
        }
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && loading && <Loading />}
      {data && (
        <div className="stack-16">
          <Card>
            <div className="stat-label">Balance left</div>
            <div className={`balance ${data.balance < 0 ? "is-negative" : ""}`}>{cost(data.balance)}</div>
            {data.balance < 0 && <div className="small muted">More has been spent than added.</div>}
          </Card>
          <div className="stat-grid">
            <Stat label="Added" value={cost(data.added)} hint="All time" />
            <Stat
              label="Spent on model calls"
              value={cost(data.spent)}
              hint={
                data.callsWithoutCost > 0
                  ? `All time · ${num(data.callsWithoutCost)} without a reported cost, not deducted`
                  : "All time"
              }
            />
          </div>
          <Card title="Add money">
            <AddMoney onAdded={reload} />
          </Card>
          <Card className="flush" title="Money added">
            <Entries data={data} />
          </Card>
          <div className="info-note small">
            The balance is a record kept here; adding money does not top up OpenRouter. Each agent call takes off the
            exact cost OpenRouter reported, so free models take off $0. Note summaries and handwriting are not
            deducted. The Costs tab lists every call.
          </div>
        </div>
      )}
    </>
  );
}

function AddMoney({ onAdded }: { onAdded: () => void }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const amountCents = parseCents(amount);
    if (!amountCents) {
      setError("Enter an amount in dollars, like 5 or 12.50.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api("/admin/accounting/entries", { method: "POST", body: JSON.stringify({ amountCents, note }) });
      setAmount("");
      setNote("");
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      {error && <ErrorNote message={error} />}
      <div className="row wrap gap-8">
        <input
          className="input"
          placeholder="Amount in $, like 5"
          aria-label="Amount in US dollars"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <input
          className="input grow"
          placeholder="Note (optional)"
          aria-label="Note"
          maxLength={200}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Adding…" : "Add"}
        </button>
      </div>
      <p className="small muted form-hint">To fix a mistake, add a minus amount, like -5.</p>
    </form>
  );
}

function Entries({ data }: { data: Accounting }) {
  if (data.entries.length === 0) return <Empty>No money added yet.</Empty>;
  return (
    <>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th className="num">Amount</th>
              <th>Note</th>
              <th>Added by</th>
            </tr>
          </thead>
          <tbody>
            {data.entries.map((entry) => (
              <tr key={entry.id}>
                <td>{dateTime(entry.createdAt)}</td>
                <td className="num strong">{cost(entry.amount)}</td>
                <td className="truncate" title={entry.note}>
                  {entry.note || "—"}
                </td>
                <td className="muted">{entry.addedBy ?? "Deleted account"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.totalEntries > data.entries.length && (
        <Empty>
          Showing the newest {num(data.entries.length)} of {num(data.totalEntries)}.
        </Empty>
      )}
    </>
  );
}
