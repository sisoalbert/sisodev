import { type FormEvent, useState } from "react";
import { type AiUsage, api, type Me, type Role, type UserDetail } from "../api.ts";
import {
  Avatar,
  Badge,
  Card,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  Stat,
  useAsync,
} from "../components/ui.tsx";
import {
  bytes,
  cost,
  country,
  date,
  dateTime,
  dollars,
  num,
  parseCents,
  platformLabel,
  randOf,
  relative,
} from "../format.ts";
import { navigate } from "../router.ts";
import { EventsTable } from "./activity.tsx";
import { AgentDot } from "./agents.tsx";

export function UserDetailPage({ id, me }: { id: string; me: Me }) {
  const { data, error, loading, reload } = useAsync(
    () => api<UserDetail>(`/admin/users/${encodeURIComponent(id)}`),
    [id],
  );
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const isSelf = id === me.id;

  async function run(confirmText: string, action: () => Promise<unknown>) {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <button className="link-btn" onClick={() => navigate("/users")}>
      ← All users
    </button>
  );

  if (error) {
    return (
      <>
        {back}
        <ErrorNote message={error} onRetry={reload} />
      </>
    );
  }
  if (!data) return loading ? <Loading /> : null;

  const { user, counts } = data;
  const nextRole: Role = user.role === "admin" ? "user" : "admin";

  return (
    <>
      {back}
      <PageHeader
        title={user.email}
        subtitle={
          <span className="row gap-8 wrap">
            <span>@{user.username ?? "—"}</span>
            {user.role === "admin" && <Badge tone="accent">Admin</Badge>}
            {user.emailVerified ? (
              <Badge tone="good">Verified</Badge>
            ) : (
              <Badge tone="warn">Unverified</Badge>
            )}
            {isSelf && <Badge>You</Badge>}
          </span>
        }
        actions={
          !isSelf && (
            <>
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  run(
                    nextRole === "admin"
                      ? `Make ${user.email} an admin? They will be able to see every account.`
                      : `Remove admin access from ${user.email}?`,
                    () =>
                      api(`/admin/users/${user.id}`, {
                        method: "PATCH",
                        body: JSON.stringify({ role: nextRole }),
                      }),
                  )
                }
              >
                {nextRole === "admin" ? "Make admin" : "Remove admin"}
              </button>
              <button
                className="btn btn-danger"
                disabled={busy || data.sessions.length === 0}
                onClick={() =>
                  run(
                    `Sign ${user.email} out on every device? Their push devices are removed too.`,
                    () =>
                      api(`/admin/users/${user.id}/revoke-sessions`, {
                        method: "POST",
                      }),
                  )
                }
              >
                Sign out everywhere
              </button>
            </>
          )
        }
      />
      {actionError && <ErrorNote message={actionError} />}

      <div className="stack-16">
        <Card>
          <div className="row gap-12">
            <Avatar
              url={user.avatarUrl}
              label={user.username ?? user.email}
              size={56}
            />
            <dl className="kv">
              <dt>User ID</dt>
              <dd className="mono small">{user.id}</dd>
              <dt>Signed up</dt>
              <dd>{dateTime(user.createdAt)}</dd>
              <dt>Last seen</dt>
              <dd>{relative(user.lastSeenAt)}</dd>
              <dt>Sign-in methods</dt>
              <dd>
                {[user.hasPassword && "Password", user.googleLinked && "Google"]
                  .filter(Boolean)
                  .join(", ") || "None"}
              </dd>
              <dt>Sign-up origin</dt>
              <dd>
                {user.signup.platform
                  ? `${platformLabel(user.signup.platform)} · ${[user.signup.city, country(user.signup.country)].filter(Boolean).join(", ")}`
                  : "Not recorded"}
                {user.signup.network && (
                  <div className="muted small">{user.signup.network}</div>
                )}
              </dd>
            </dl>
          </div>
        </Card>
        <div className="stat-grid">
          <Stat label="Notes" value={counts.notes} />
          <Stat
            label="Note photos"
            value={counts.photos}
            hint={bytes(counts.photoBytes)}
          />
          <Stat label="Conversations" value={counts.conversations} />
          <Stat label="Reminders" value={counts.reminders} />
          <Stat label="Notifications" value={counts.notifications} />
        </div>

        {user.ai && <AiLimitCard userId={user.id} ai={user.ai} onSaved={reload} />}

        <Card title={`AI agents (${data.agents.length})`} className="flush">
          {data.agents.length === 0 ? (
            <Empty>No agents.</Empty>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Created</th>
                    <th>Last message</th>
                    <th className="num">Messages</th>
                    <th>Reminders</th>
                  </tr>
                </thead>
                <tbody>
                  {data.agents.map((a) => {
                    const open = () => navigate(`/agents/${a.userId}`);
                    return (
                      <tr
                        key={a.userId}
                        className="clickable"
                        onClick={open}
                        onKeyDown={(e) => e.key === "Enter" && open()}
                        tabIndex={0}
                      >
                        <td>
                          <div className="user-cell">
                            <AgentDot color={a.color} />
                            <div>
                              <div className="strong">{a.name}</div>
                              <div className="muted small">@{a.handle ?? "—"}</div>
                            </div>
                          </div>
                        </td>
                        <td>{date(a.createdAt)}</td>
                        <td>{a.lastMessageAt ? relative(a.lastMessageAt) : <span className="muted">No messages</span>}</td>
                        <td className="num">{num(a.messages)}</td>
                        <td>
                          {a.scheduledReminders > 0 ? (
                            <Badge tone="accent">{num(a.scheduledReminders)} scheduled</Badge>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card
          title={`Active sessions (${data.sessions.length})`}
          className="flush"
        >
          {data.sessions.length === 0 ? (
            <Empty>Signed out everywhere.</Empty>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Platform</th>
                    <th>Client</th>
                    <th>Started</th>
                    <th>Last seen</th>
                    <th>Expires</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((s) => (
                    <tr key={s.id}>
                      <td>
                        {platformLabel(s.platform)}{" "}
                        {s.current && <Badge tone="accent">This session</Badge>}
                      </td>
                      <td
                        className="truncate small muted"
                        title={s.userAgent ?? ""}
                      >
                        {s.userAgent ?? "—"}
                      </td>
                      <td>{date(s.createdAt)}</td>
                      <td>{relative(s.lastSeenAt)}</td>
                      <td>{date(s.expiresAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card
          title={`Push devices (${data.pushDevices.length})`}
          className="flush"
        >
          {data.pushDevices.length === 0 ? (
            <Empty>No devices registered for push.</Empty>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Platform</th>
                    <th>Service</th>
                    <th>Registered</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {data.pushDevices.map((d) => (
                    <tr key={d.id}>
                      <td>{platformLabel(d.platform)}</td>
                      <td>{d.kind === "web" ? "Web Push" : "Expo"}</td>
                      <td>{date(d.createdAt)}</td>
                      <td>{relative(d.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card
          title="Security events"
          aside={<span className="muted small">Last 50, kept 90 days</span>}
          className="flush"
        >
          {data.events.length === 0 ? (
            <Empty>No events recorded.</Empty>
          ) : (
            <EventsTable events={data.events} showUser={false} />
          )}
        </Card>
      </div>
      <p className="muted small footnote">
        Notes, chats between people and email reminders are private: this page shows counts only,
        and raw IP addresses are never shown. AI agent chats open from the agent page (audited).
      </p>
    </>
  );
}

/** What the user's agents have cost this month, and the limit on it. */
function AiLimitCard({ userId, ai, onSaved }: { userId: string; ai: AiUsage; onSaved: () => void }) {
  const [amount, setAmount] = useState((ai.limitCents / 100).toFixed(2));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const reached = ai.spent * 100 >= ai.limitCents;

  async function save(limitCents: number | null) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api(`/admin/users/${encodeURIComponent(userId)}/ai-limit`, {
        method: "PUT",
        body: JSON.stringify({ limitCents }),
      });
      setAmount(((limitCents ?? ai.defaultLimitCents) / 100).toFixed(2));
      setSaved(true);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const cents = parseCents(amount);
    if (cents === null || cents < 0) {
      setSaved(false);
      setError("Enter an amount in dollars, like 0.50 or 5.");
      return;
    }
    void save(cents);
  }

  return (
    <Card
      title="Monthly AI limit"
      aside={reached ? <Badge tone="warn">Limit reached</Badge> : undefined}
    >
      <p>
        <span className="strong">{cost(ai.spent)}</span> spent this month of{" "}
        <span className="strong">{dollars(ai.limitCents)}</span>
        <span className="muted">{ai.isCustomLimit ? " (set for this user)" : " (default)"}</span>
        <span className="muted small limit-rand">
          {randOf(ai.spent, ai.limitCents / 100)}
        </span>
      </p>
      {error && <ErrorNote message={error} />}
      <form className="row wrap gap-8" onSubmit={submit}>
        <input
          className="input"
          inputMode="decimal"
          aria-label="Monthly AI limit in US dollars"
          required
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setSaved(false);
          }}
        />
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save limit"}
        </button>
        {ai.isCustomLimit && (
          <button className="btn" type="button" disabled={busy} onClick={() => void save(null)}>
            Use default ({dollars(ai.defaultLimitCents)})
          </button>
        )}
        {saved && <span className="muted small" role="status">Saved</span>}
      </form>
      <p className="small muted form-hint">
        In US dollars, reset on the 1st of each month (UTC). At the limit the user is emailed once
        and their agents stop replying. $0 turns AI replies off.
      </p>
    </Card>
  );
}
