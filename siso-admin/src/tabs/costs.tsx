import { useEffect, useRef, useState } from "react";
import { api, type CostGroup, type CostStats, type ModelCall, type ModelCallPage } from "../api.ts";
import { BarList, ColumnChart } from "../components/charts.tsx";
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { cost, costWithRand, date, dateTime, num, rand, ZAR_PER_USD, ZAR_RATE_DATE } from "../format.ts";
import { navigate } from "../router.ts";

const RANGES = [7, 30, 90];
const PAGE_SIZE = 50;
const TOP = 10;
/** The API's `model` filter value for calls that never reached a model. */
const UNKNOWN_MODEL = "unknown";
const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

const ERROR_LABELS: Record<string, string> = {
  timeout: "Timed out",
  network_error: "No connection",
  http_error: "Refused",
  invalid_json: "Unreadable response",
  upstream_error: "Provider error",
  empty_response: "Empty response",
};

const count = (value: number | null) => (value === null ? "Unknown" : num(Math.round(value)));
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const seconds = (ms: number) => `${num(Math.round(ms / 100) / 10)} s`;
const agentLabel = (a: { userId: string; name: string | null; handle: string | null }) =>
  a.name === null ? `Deleted agent ${a.userId.slice(0, 8)}` : `${a.name} (@${a.handle ?? "—"})`;
const modelLabel = (model: string | null) => model ?? "No model reached";

/** What the AI agents' model calls cost: totals, trends and every single call. */
export function CostsTab() {
  const [days, setDays] = useState(30);
  const [refreshKey, setRefreshKey] = useState(0);
  const stats = useAsync(() => api<CostStats>(`/admin/costs/stats?days=${days}`), [days, refreshKey]);

  return (
    <>
      <PageHeader
        title="Costs"
        subtitle="What the AI agents' model calls use"
        actions={
          <>
            <select
              className="input"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              aria-label="Period"
            >
              {RANGES.map((d) => (
                <option key={d} value={d}>
                  Last {d} days
                </option>
              ))}
            </select>
            <button className="btn" onClick={() => setRefreshKey((k) => k + 1)} disabled={stats.loading}>
              Refresh
            </button>
          </>
        }
      />
      {stats.error && <ErrorNote message={stats.error} onRetry={stats.reload} />}
      {!stats.data && stats.loading && <Loading />}
      {stats.data && <CostStatsBody stats={stats.data} />}
      <h2 className="section-title">Every call</h2>
      <CallList stats={stats.data} refreshKey={refreshKey} />
    </>
  );
}

function CostStatsBody({ stats }: { stats: CostStats }) {
  const t = stats.totals;
  const partial = (known: number) =>
    known < t.calls ? `reported by ${num(known)} of ${plural(t.calls, "call")}` : null;
  const chart = (value: (d: CostGroup) => number) =>
    stats.byDay.map((d) => ({
      key: d.day,
      label: shortDay.format(new Date(`${d.day}T00:00:00Z`)),
      value: value(d),
    }));
  const detail = (g: CostGroup) => `${plural(g.calls, "call")}, cost ${costWithRand(g.cost)}`;

  return (
    <div className="stack-16">
      <div className="info-note small">
        {stats.recordedSince ? (
          <>
            The oldest call on record is from <strong>{date(stats.recordedSince)}</strong>. Calls made before
            recording was added are not counted, and records are kept for {num(stats.retentionDays)} days.
          </>
        ) : (
          <>No call has been recorded yet. Recording starts with the next agent reply; earlier calls are not counted.</>
        )}{" "}
        Totals cover agent calls only, not note summaries or handwriting, so they can be lower than the OpenRouter
        bill. Costs are in US dollars, as OpenRouter reports them. Rand amounts are
        estimates at R{ZAR_PER_USD.toFixed(2)} to the dollar ({ZAR_RATE_DATE}). Days are in UTC.
      </div>
      <div className="stat-grid">
        <Stat
          label="Total cost"
          value={cost(t.calls === 0 ? 0 : t.cost)}
          hint={[(t.cost !== null || t.calls === 0) && rand(t.cost ?? 0), partial(t.callsWithCost)].filter(Boolean).join(" · ")}
        />
        <Stat
          label="Model calls"
          value={t.calls}
          hint={`${plural(t.replies, "reply", "replies")} · ${plural(t.retries, "retry", "retries")}`}
        />
        <Stat
          label="Total tokens"
          value={t.calls === 0 ? "0" : count(t.totalTokens)}
          hint={
            <>
              {count(t.promptTokens ?? (t.calls === 0 ? 0 : null))} in ·{" "}
              {count(t.completionTokens ?? (t.calls === 0 ? 0 : null))} out
              {t.cacheWriteTokens ? <div>{num(t.cacheWriteTokens)} written to cache</div> : null}
              {partial(t.callsWithTokens) && <div>{partial(t.callsWithTokens)}</div>}
            </>
          }
        />
        <Stat
          label="Average tokens per reply"
          value={t.avgTokensPerReply === null ? "—" : count(t.avgTokensPerReply)}
          hint={t.calls === 0 ? "No replies" : `average cost ${costWithRand(t.avgCostPerReply)}`}
        />
        <Stat
          label="Failed calls"
          value={t.failed}
          hint={t.calls ? `${num(Math.round((t.failed / t.calls) * 1000) / 10)}% of calls` : "No calls"}
        />
        <Stat
          label="Average response time"
          value={t.avgDurationMs === null ? "—" : seconds(t.avgDurationMs)}
          hint="Successful calls"
        />
      </div>

      <div className="grid-3">
        <Card title="Cost per day">
          <ColumnChart valueLabel="spent" format={costWithRand} axisFormat={cost} data={chart((d) => d.cost ?? 0)} />
        </Card>
        <Card title="Tokens per day">
          <ColumnChart valueLabel="tokens" data={chart((d) => d.totalTokens ?? 0)} />
        </Card>
        <Card title="Calls per day">
          <ColumnChart valueLabel="calls" data={chart((d) => d.calls)} />
        </Card>
      </div>
      <div className="grid-2">
        <Card title="Agents by tokens">
          <BarList
            empty="No calls in this period"
            total={t.totalTokens ?? 0}
            data={stats.byAgent.slice(0, TOP).map((a) => ({
              label: agentLabel({ ...a, userId: a.agentUserId }),
              value: a.totalTokens ?? 0,
              detail: detail(a),
            }))}
          />
        </Card>
        <Card title="Models by tokens">
          <BarList
            empty="No calls in this period"
            total={t.totalTokens ?? 0}
            data={stats.byModel.slice(0, TOP).map((m) => ({
              label: modelLabel(m.model),
              value: m.totalTokens ?? 0,
              detail: detail(m),
            }))}
          />
        </Card>
      </div>
    </div>
  );
}

function CallList({ stats, refreshKey }: { stats: CostStats | null; refreshKey: number }) {
  const [agent, setAgent] = useState("");
  const [model, setModel] = useState("");
  const [status, setStatus] = useState("");
  const [calls, setCalls] = useState<ModelCall[] | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may change the list, so a slow answer to an old filter is dropped.
  const seq = useRef(0);

  async function load(before: string | null) {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (agent) params.set("agent", agent);
    if (model) params.set("model", model);
    if (status) params.set("status", status);
    if (before) params.set("before", before);
    try {
      const page = await api<ModelCallPage>(`/admin/costs/calls?${params}`);
      if (id !== seq.current) return;
      setCalls((current) => (before && current ? [...current, ...page.calls] : page.calls));
      setNextBefore(page.nextBefore);
    } catch (e) {
      if (id !== seq.current) return;
      // Rows from the previous filter must not look like this one's.
      if (!before) {
        setCalls(null);
        setNextBefore(null);
      }
      setError((e as Error).message);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, model, status, refreshKey]);

  // The options come from the chosen period; a selected one stays listed when the period changes.
  const agents = (stats?.byAgent ?? []).map((a) => ({
    value: a.agentUserId,
    label: agentLabel({ ...a, userId: a.agentUserId }),
  }));
  const models = (stats?.byModel ?? []).map((m) => ({
    value: m.model ?? UNKNOWN_MODEL,
    label: modelLabel(m.model),
  }));
  const filtered = Boolean(agent || model || status);

  return (
    <>
      <div className="filters">
        <Filter label="Agent" all="All agents" value={agent} onChange={setAgent} options={agents} />
        <Filter label="Model" all="All models" value={model} onChange={setModel} options={models} />
        <Filter
          label="Result"
          all="All results"
          value={status}
          onChange={setStatus}
          options={[
            { value: "ok", label: "OK" },
            { value: "failed", label: "Failed" },
          ]}
        />
      </div>
      {error && <ErrorNote message={error} onRetry={() => void load(calls ? nextBefore : null)} />}
      {(calls || loading) && (
        <Card className="flush">
          {!calls ? (
            <Loading />
          ) : calls.length === 0 ? (
            <Empty>{filtered ? "No calls match these filters." : "No calls recorded yet."}</Empty>
          ) : (
            <div className="table-scroll">
              <table className={`table compact calls ${loading ? "is-stale" : ""}`}>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Agent</th>
                    <th>Model</th>
                    <th className="num">Tokens in</th>
                    <th className="num">Tokens out</th>
                    <th className="num">Cost</th>
                    <th className="num">Duration</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((call) => (
                    <CallRow key={call.id} call={call} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      {calls && nextBefore && (
        <div className="pager">
          <button className="btn" onClick={() => void load(nextBefore)} disabled={loading}>
            {loading ? "Loading…" : "Load older"}
          </button>
        </div>
      )}
    </>
  );
}

function Filter(props: {
  label: string;
  all: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  const missing = props.value !== "" && !props.options.some((o) => o.value === props.value);
  return (
    <select
      className="input"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      aria-label={props.label}
    >
      <option value="">{props.all}</option>
      {missing && <option value={props.value}>{props.value}</option>}
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function CallRow({ call: c }: { call: ModelCall }) {
  const { agent } = c;
  return (
    <tr>
      <td title={c.createdAt}>
        <div>{dateTime(c.createdAt)}</div>
        <div className="muted small" title={`Run ${c.runId}`}>
          {c.callIndex === 0 ? "Transcription" : `Call ${c.callIndex}`}
          {c.attempt > 1 && " · retry"}
        </div>
      </td>
      <td>
        {agent.name === null ? (
          <div className="muted">Deleted agent</div>
        ) : (
          <a
            href={`#/agents/${agent.userId}`}
            onClick={(e) => {
              e.preventDefault();
              navigate(`/agents/${agent.userId}`);
            }}
          >
            {agent.name}
          </a>
        )}
        <div className="muted small mono" title={agent.userId}>
          {agent.userId.slice(0, 8)}…
        </div>
      </td>
      <td>
        <div className="truncate" title={`${modelLabel(c.model)} (asked for ${c.requestedModel})`}>
          {c.model ?? <span className="muted">{modelLabel(null)}</span>}
        </div>
        {c.generationId && <div className="muted small mono truncate" title={c.generationId}>
            {c.generationId}
          </div>}
      </td>
      <td className="num">
        <TokenCount value={c.promptTokens} />
        {c.cachedTokens ? <div className="muted small">{num(c.cachedTokens)} cached</div> : null}
        {c.cacheWriteTokens ? <div className="muted small">{num(c.cacheWriteTokens)} cache write</div> : null}
      </td>
      <td className="num">
        <TokenCount value={c.completionTokens} />
        {c.reasoningTokens ? <div className="muted small">{num(c.reasoningTokens)} reasoning</div> : null}
      </td>
      <td className="num">
        {c.cost === null ? (
          <span className="muted">Unknown</span>
        ) : (
          <>
            {cost(c.cost)}
            <div className="muted small">{rand(c.cost)}</div>
          </>
        )}
      </td>
      <td className="num">{seconds(c.durationMs)}</td>
      <td>
        <Badge tone={c.ok ? "good" : "bad"}>
          {c.ok ? "OK" : (ERROR_LABELS[c.error ?? ""] ?? "Failed")}
        </Badge>
        {(!c.ok && c.httpStatus !== null && c.httpStatus !== 200) || (c.finishReason && c.finishReason !== "stop") ? (
          <div className="muted small">
            {!c.ok && c.httpStatus !== null && c.httpStatus !== 200 ? `HTTP ${c.httpStatus}` : c.finishReason}
          </div>
        ) : null}
      </td>
    </tr>
  );
}

function TokenCount({ value }: { value: number | null }) {
  return value === null ? <span className="muted">Unknown</span> : num(value);
}
