import { useEffect, useState } from "react";
import { type AdminAgent, type AgentList, type AgentStats, api } from "../api.ts";
import { BarList, ColumnChart } from "../components/charts.tsx";
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { date, num, relative } from "../format.ts";
import { navigate } from "../router.ts";

const PAGE_SIZE = 25;
const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

/** Accent colors an agent can pick (siso-client/src/lib/frog.ts AGENT_COLORS). */
export const AGENT_COLOR_HEX: Record<string, string> = {
  blue: "#0A84FF",
  purple: "#A855C8",
  green: "#2BAA50",
  amber: "#D4870F",
  red: "#D6325A",
  sky: "#55A9D3",
};

const TOOL_LABELS: Record<string, string> = {
  create_reminder: "Create reminder",
  list_reminders: "List reminders",
  update_reminder: "Update reminder",
  cancel_reminder: "Cancel reminder",
  complete_reminder: "Complete reminder",
  snooze_reminder: "Snooze reminder",
  add_memory: "Add memory",
  remove_memory: "Remove memory",
  create_note: "Create note",
  read_note: "Read note",
  update_note: "Update note",
  delete_note: "Delete note",
};

export const toolLabel = (tool: string) => TOOL_LABELS[tool] ?? tool;

export function AgentDot({ color, size = 28 }: { color: string; size?: number }) {
  const hex = AGENT_COLOR_HEX[color] ?? AGENT_COLOR_HEX.blue;
  return (
    <span
      className="agent-dot"
      style={{ width: size, height: size, background: `${hex}26`, borderColor: hex, color: hex }}
      aria-hidden="true"
    >
      AI
    </span>
  );
}

/** AI agents: usage across all agents and the list; a row opens the agent page. */
export function AgentsTab() {
  const stats = useAsync(() => api<AgentStats>("/admin/agents/stats"), []);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(query.trim());
      setPage(0);
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const list = useAsync(() => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (debounced) params.set("q", debounced);
    return api<AgentList>(`/admin/agents?${params}`);
  }, [debounced, page]);

  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader
        title="Agents"
        subtitle="AI agents, their chats and the tools they call"
        actions={
          <button
            className="btn"
            onClick={() => {
              stats.reload();
              list.reload();
            }}
            disabled={stats.loading || list.loading}
          >
            Refresh
          </button>
        }
      />
      {stats.error && <ErrorNote message={stats.error} onRetry={stats.reload} />}
      {!stats.data && stats.loading && <Loading />}
      {stats.data && <AgentStatsBody stats={stats.data} />}

      <h2 className="section-title">All agents</h2>
      <div className="filters">
        <input
          className="input grow"
          type="search"
          placeholder="Search agent name, @handle or owner email"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search agents"
        />
      </div>
      {list.error && <ErrorNote message={list.error} onRetry={list.reload} />}
      <Card className="flush">
        {!list.data && list.loading ? (
          <Loading />
        ) : list.data && list.data.agents.length === 0 ? (
          <Empty>No agents match.</Empty>
        ) : (
          list.data && (
            <div className="table-scroll">
              <table className={`table ${list.loading ? "is-stale" : ""}`}>
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th>Owner</th>
                    <th>Last message</th>
                    <th className="num">Messages</th>
                    <th className="num">Traced replies (30d)</th>
                    <th className="num">Traced tool calls (30d)</th>
                    <th>Reminders</th>
                    <th>Memory</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.agents.map((a) => (
                    <AgentRow key={a.userId} agent={a} />
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </Card>
      {list.data && list.data.total > PAGE_SIZE && (
        <div className="pager">
          <button className="btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            Previous
          </button>
          <span className="muted">
            Page {page + 1} of {pages}
          </span>
          <button className="btn" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </button>
        </div>
      )}
      <p className="muted small footnote">
        Opening an agent or its chat is recorded in the owner's security log. Chats between people
        are never shown.
      </p>
    </>
  );
}

/** Explains where the traced numbers start, so zeros are never mistaken for "no activity". */
export function TracingNote({ since, what }: { since: string | null; what: string }) {
  return (
    <div className="info-note small">
      {since ? (
        <>
          Run tracing began on <strong>{shortDay.format(new Date(`${since.slice(0, 10)}T00:00:00Z`))}</strong>.{" "}
          {what} before then happened but has no trace.
        </>
      ) : (
        <>
          No agent run has been traced yet. Traces start with the next reply or reminder; {what.toLowerCase()}{" "}
          from before tracing existed has no trace.
        </>
      )}
    </div>
  );
}

function AgentStatsBody({ stats }: { stats: AgentStats }) {
  const u = stats.last30d;
  const scheduled = stats.chatReminders.find((r) => r.status === "scheduled")?.count ?? 0;
  return (
    <div className="stack-16">
      <h2 className="section-title flush-top">All time</h2>
      <div className="stat-grid">
        <Stat label="Agents" value={stats.agents} hint={`${num(stats.owners)} owners`} />
        <Stat label="Agent chats" value={stats.chats} hint={`${num(stats.activeChats7d)} active in 7 days`} />
        <Stat label="Messages in agent chats" value={stats.messages} />
        <Stat
          label="Chat reminders"
          value={stats.remindersCreated}
          hint={`${num(scheduled)} scheduled · each from create_reminder`}
        />
        <Stat label="Agents with memory" value={stats.withMemory} />
      </div>

      <h2 className="section-title">Traced runs (last 30 days)</h2>
      <TracingNote since={stats.tracingSince} what="Agent activity" />
      <div className="stat-grid">
        <Stat label="Traced replies" value={u.runs} hint={`${num(u.modelCalls)} model calls`} />
        <Stat
          label="Traced tool calls"
          value={u.toolCalls}
          hint={u.toolErrors ? `${num(u.toolErrors)} failed` : "None failed"}
        />
        <Stat label="Fallback replies" value={u.fallbacks} hint="Model failed or rate limited" />
        <Stat label="Reminders posted" value={u.remindersPosted} />
      </div>
      <div className="grid-2">
        <Card title="Traced replies per day">
          <ColumnChart
            valueLabel="replies"
            data={stats.runsByDay.map((d) => ({
              key: d.day,
              label: shortDay.format(new Date(`${d.day}T00:00:00Z`)),
              value: d.count,
            }))}
          />
        </Card>
        <Card title="Tools called (traced, 30d)">
          <BarList
            empty="No traced tool calls yet"
            data={stats.toolUsage30d.map((t) => ({ label: toolLabel(t.tool), value: t.count }))}
          />
        </Card>
      </div>
    </div>
  );
}

function AgentRow({ agent: a }: { agent: AdminAgent }) {
  const open = () => navigate(`/agents/${a.userId}`);
  return (
    <tr className="clickable" onClick={open} onKeyDown={(e) => e.key === "Enter" && open()} tabIndex={0}>
      <td>
        <div className="user-cell">
          <AgentDot color={a.color} />
          <div>
            <div className="strong">{a.name}</div>
            <div className="muted small">
              @{a.handle ?? "—"} · created {date(a.createdAt)}
            </div>
          </div>
        </div>
      </td>
      <td>
        <div className="truncate" title={a.owner.email}>
          {a.owner.email}
        </div>
        <div className="muted small">@{a.owner.username ?? "—"}</div>
      </td>
      <td title={a.lastMessageAt ?? ""}>{a.lastMessageAt ? relative(a.lastMessageAt) : <span className="muted">No messages</span>}</td>
      <td className="num">{num(a.messages)}</td>
      <td className="num">
        {num(a.runs30d)}
        {a.fallbacks30d > 0 && (
          <div>
            <Badge tone="warn">{num(a.fallbacks30d)} fallback</Badge>
          </div>
        )}
      </td>
      <td className="num">{num(a.toolCalls30d)}</td>
      <td>{a.scheduledReminders > 0 ? <Badge tone="accent">{num(a.scheduledReminders)} scheduled</Badge> : <span className="muted">—</span>}</td>
      <td>{a.memoryChars > 0 ? <span>{num(a.memoryChars)} chars</span> : <span className="muted">Empty</span>}</td>
    </tr>
  );
}
