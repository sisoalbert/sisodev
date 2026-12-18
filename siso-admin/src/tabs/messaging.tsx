import { api, type Stats } from "../api.ts";
import { BarList } from "../components/charts.tsx";
import { Card, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { num, platformLabel } from "../format.ts";

const REMINDER_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  sent: "Sent",
  failed: "Failed",
};

const NOTIFICATION_LABELS: Record<string, string> = {
  chat: "Chat",
  reminder: "Reminder",
  system: "System",
};

/** Push devices, the in-app notifications list and email reminders (automations). */
export function MessagingTab() {
  const { data, error, loading, reload } = useAsync(() => api<Stats>("/admin/stats"), []);

  return (
    <>
      <PageHeader
        title="Messaging"
        subtitle="Push devices, notifications and reminders"
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            Refresh
          </button>
        }
      />
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && loading && <Loading />}
      {data && <MessagingBody stats={data} />}
    </>
  );
}

function MessagingBody({ stats }: { stats: Stats }) {
  const devices = stats.pushDevices.reduce((sum, r) => sum + r.count, 0);
  const notifications = stats.notifications.reduce((sum, r) => sum + r.count, 0);
  const unread = stats.notifications.reduce((sum, r) => sum + (r.unread ?? 0), 0);
  const reminders = stats.reminders.reduce((sum, r) => sum + r.count, 0);
  const failed = stats.reminders.find((r) => r.status === "failed")?.count ?? 0;

  return (
    <div className="stack-16">
      <div className="stat-grid">
        <Stat label="Push devices" value={devices} />
        <Stat label="Notifications" value={notifications} hint={`${num(unread)} unread`} />
        <Stat label="Reminders" value={reminders} hint={failed ? `${num(failed)} failed` : "None failed"} />
        <Stat label="Messages sent" value={stats.content.messages} hint={`${num(stats.content.conversations)} conversations`} />
      </div>
      <div className="grid-3">
        <Card title="Push devices by platform">
          <BarList
            empty="No devices registered"
            data={stats.pushDevices.map((r) => ({ label: platformLabel(r.platform), value: r.count }))}
          />
        </Card>
        <Card title="Notifications by type">
          <BarList
            empty="No notifications"
            data={stats.notifications.map((r) => ({ label: NOTIFICATION_LABELS[r.type] ?? r.type, value: r.count }))}
          />
        </Card>
        <Card title="Reminders by status">
          <BarList
            empty="No reminders"
            data={stats.reminders.map((r) => ({ label: REMINDER_LABELS[r.status] ?? r.status, value: r.count }))}
          />
        </Card>
      </div>
    </div>
  );
}
