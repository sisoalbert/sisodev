import { API_URL, type Me } from "../api.ts";
import { Badge, Card, PageHeader, useAsync } from "../components/ui.tsx";
import { relative } from "../format.ts";

type Health = { status: string; database: string; latencyMs: number; checkedAt: string };

async function checkHealth(): Promise<Health> {
  const started = performance.now();
  const res = await fetch(`${API_URL}/health`).catch(() => null);
  const latencyMs = Math.round(performance.now() - started);
  const body = (await res?.json().catch(() => null)) as { status?: string; database?: string } | null;
  return {
    status: body?.status ?? (res ? `HTTP ${res.status}` : "unreachable"),
    database: body?.database ?? "unknown",
    latencyMs,
    checkedAt: new Date().toISOString(),
  };
}

export function SystemTab({ me }: { me: Me }) {
  const { data, loading, reload } = useAsync(checkHealth, []);
  const ok = data?.status === "ok";

  return (
    <>
      <PageHeader
        title="System"
        subtitle="API health and this admin session"
        actions={
          <button className="btn" onClick={reload} disabled={loading}>
            Check again
          </button>
        }
      />
      <div className="grid-2">
        <Card title="API">
          <dl className="kv">
            <dt>Endpoint</dt>
            <dd className="mono small">{API_URL}</dd>
            <dt>Status</dt>
            <dd>{data ? <Badge tone={ok ? "good" : "bad"}>{ok ? "Healthy" : data.status}</Badge> : "Checking…"}</dd>
            <dt>Database (D1)</dt>
            <dd>{data ? <Badge tone={data.database === "ok" ? "good" : "bad"}>{data.database}</Badge> : "—"}</dd>
            <dt>Round trip</dt>
            <dd>{data ? `${data.latencyMs} ms` : "—"}</dd>
            <dt>Checked</dt>
            <dd>{data ? relative(data.checkedAt) : "—"}</dd>
          </dl>
        </Card>
        <Card title="Signed in as">
          <dl className="kv">
            <dt>Email</dt>
            <dd>{me.email}</dd>
            <dt>Username</dt>
            <dd>@{me.username ?? "—"}</dd>
            <dt>Role</dt>
            <dd>
              <Badge tone="accent">Admin</Badge>
            </dd>
            <dt>Session</dt>
            <dd className="small">Ends when this tab closes</dd>
          </dl>
        </Card>
      </div>
    </>
  );
}
