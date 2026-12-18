import { useEffect, useState } from "react";
import { api, type AuditEvent } from "../api.ts";
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader } from "../components/ui.tsx";
import { country, dateTime, EVENT_TYPES, eventLabel, platformLabel, relative } from "../format.ts";
import { navigate } from "../router.ts";

const TONES: Record<string, "bad" | "warn" | "good" | "accent" | "neutral"> = {
  login_failed: "bad",
  account_deleted: "bad",
  password_reset: "warn",
  admin_role_changed: "accent",
  admin_sessions_revoked: "accent",
  signup: "good",
};

export function EventsTable({ events, showUser }: { events: AuditEvent[]; showUser: boolean }) {
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>When</th>
            <th>Event</th>
            {showUser && <th>Account</th>}
            <th>Method</th>
            <th>Platform</th>
            <th>Location</th>
            <th>Network</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td title={dateTime(e.createdAt)}>{relative(e.createdAt)}</td>
              <td>
                <Badge tone={TONES[e.event] ?? "neutral"}>{eventLabel(e.event)}</Badge>
              </td>
              {showUser && (
                <td>
                  {e.userId && e.email ? (
                    <button className="link-btn" onClick={() => navigate(`/users/${e.userId}`)}>
                      {e.email}
                    </button>
                  ) : (
                    <span className="muted">{e.userId ? "Deleted account" : "Unknown email"}</span>
                  )}
                </td>
              )}
              <td>{e.method ? (e.method === "google" ? "Google" : "Password") : <span className="muted">—</span>}</td>
              <td>{platformLabel(e.platform)}</td>
              <td>{[e.city, country(e.country)].filter(Boolean).join(", ")}</td>
              <td className="truncate muted small" title={e.network ?? ""}>
                {e.network ?? "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Page = { events: AuditEvent[]; nextBefore: string | null };

export function ActivityTab() {
  const [event, setEvent] = useState("");
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  async function load(before: string | null) {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ limit: "50" });
    if (event) params.set("event", event);
    if (before) params.set("before", before);
    try {
      const page = await api<Page>(`/admin/audit-events?${params}`);
      setEvents((prev) => (before ? [...prev, ...page.events] : page.events));
      setNext(page.nextBefore);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setEvents([]);
    void load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event, nonce]);

  return (
    <>
      <PageHeader
        title="Activity"
        subtitle="Security events across all accounts. Coarse location only, kept for 90 days."
        actions={
          <button className="btn" onClick={() => setNonce((n) => n + 1)} disabled={loading}>
            Refresh
          </button>
        }
      />
      <div className="filters">
        <select className="input" value={event} onChange={(e) => setEvent(e.target.value)} aria-label="Event type">
          <option value="">All events</option>
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {eventLabel(t)}
            </option>
          ))}
        </select>
      </div>
      {error && <ErrorNote message={error} onRetry={() => setNonce((n) => n + 1)} />}
      <Card className="flush">
        {events.length === 0 ? loading ? <Loading /> : <Empty>No events.</Empty> : <EventsTable events={events} showUser />}
      </Card>
      {next && (
        <div className="pager">
          <button className="btn" disabled={loading} onClick={() => load(next)}>
            {loading ? "Loading…" : "Load older"}
          </button>
        </div>
      )}
    </>
  );
}
