import { api, type Stats } from "../api.ts";
import { BarList, ColumnChart } from "../components/charts.tsx";
import { Card, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { bytes, country, eventLabel, num, platformLabel, relative } from "../format.ts";

const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

export function OverviewTab() {
  const { data, error, loading, reload } = useAsync(() => api<Stats>("/admin/stats"), []);

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle={data ? `Updated ${relative(data.generatedAt)}` : "Accounts, activity and content"}
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            Refresh
          </button>
        }
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && loading && <Loading />}
      {data && <OverviewBody stats={data} />}
    </>
  );
}

function OverviewBody({ stats }: { stats: Stats }) {
  const { users, activeUsers, content } = stats;
  const verifiedPct = users.total ? Math.round((users.verified / users.total) * 100) : 0;

  return (
    <div className="stack-16">
      <div className="stat-grid">
        <Stat label="Users" value={users.total} hint={`${num(users.admins)} admin${users.admins === 1 ? "" : "s"}`} />
        <Stat label="New this week" value={users.new7d} hint={`${num(users.new24h)} today · ${num(users.new30d)} in 30 days`} />
        <Stat label="Active (7 days)" value={activeUsers.week} hint={`${num(activeUsers.day)} today · ${num(activeUsers.month)} in 30 days`} />
        <Stat label="Verified email" value={`${verifiedPct}%`} hint={`${num(users.verified)} of ${num(users.total)}`} />
        <Stat label="Active sessions" value={stats.activeSessions} />
      </div>

      <Card title="Sign-ups, last 30 days">
        <ColumnChart
          valueLabel="sign-ups"
          data={stats.signupsByDay.map((d) => ({
            key: d.day,
            label: shortDay.format(new Date(`${d.day}T00:00:00Z`)),
            value: d.count,
          }))}
        />
      </Card>

      <div className="grid-2">
        <Card title="Sign-ups by platform">
          <BarList data={stats.signupsByPlatform.map((r) => ({ label: platformLabel(r.platform), value: r.count }))} />
        </Card>
        <Card title="Top countries">
          <BarList data={stats.signupsByCountry.map((r) => ({ label: country(r.country), value: r.count }))} />
        </Card>
      </div>

      <div className="grid-2">
        <Card title="Content">
          <dl className="kv">
            <dt>Notes</dt>
            <dd>{num(content.notes)}</dd>
            <dt>Note photos</dt>
            <dd>
              {num(content.photos)} <span className="muted">({bytes(content.photoBytes)})</span>
            </dd>
            <dt>Conversations</dt>
            <dd>
              {num(content.conversations)} <span className="muted">({num(content.activeConversations)} with messages)</span>
            </dd>
            <dt>Messages sent</dt>
            <dd>{num(content.messages)}</dd>
            <dt>Profile photos</dt>
            <dd>{num(content.avatars)}</dd>
          </dl>
        </Card>
        <Card title="Security events, last 7 days">
          <BarList
            empty="No events this week"
            data={stats.auditLast7d.map((r) => ({ label: eventLabel(r.event), value: r.count }))}
          />
        </Card>
      </div>
    </div>
  );
}
