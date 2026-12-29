import { useEffect, useState } from "react";
import { type AgentDetail, type AgentRun, type AgentThread, type AgentTraceStep, api, type ThreadMessage } from "../api.ts";
import { BarList, ColumnChart } from "../components/charts.tsx";
import { Badge, Card, Empty, ErrorNote, Loading, PageHeader, Stat, useAsync } from "../components/ui.tsx";
import { costWithRand, date, dateTime, num, relative } from "../format.ts";
import { navigate } from "../router.ts";
import { AgentDot, toolLabel, TracingNote } from "./agents.tsx";

/** How chat reminder posts start (siso-backend/src/lib/reminders.ts REMINDER_TEXT_PREFIX). */
const REMINDER_PREFIX = "⏰ Reminder: ";

const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

const OUTCOME: Record<AgentRun["outcome"], { label: string; tone: "good" | "warn" | "bad" }> = {
  ok: { label: "OK", tone: "good" },
  fallback: { label: "Fallback reply", tone: "warn" },
  rate_limited: { label: "Rate limited", tone: "warn" },
  limit_reached: { label: "Monthly limit", tone: "warn" },
  not_configured: { label: "No API key", tone: "bad" },
  error: { label: "Error", tone: "bad" },
};

const REMINDER_STATUS_TONE: Record<string, "accent" | "good" | "bad"> = {
  scheduled: "accent",
  sent: "good",
  failed: "bad",
};

export function AgentDetailPage({ id }: { id: string }) {
  const { data, error, loading, reload } = useAsync(
    () => api<AgentDetail>(`/admin/agents/${encodeURIComponent(id)}`),
    [id],
  );

  const back = (
    <button className="link-btn" onClick={() => navigate("/agents")}>
      ← All agents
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

  const { agent, owner } = data;
  const u = data.last30d;
  const h = data.history;

  return (
    <>
      {back}
      <PageHeader
        title={agent.name}
        subtitle={
          <span className="row gap-8 wrap">
            <span>@{agent.handle ?? "—"}</span>
            <span className="muted">
              owned by{" "}
              <a
                href={`#/users/${owner.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/users/${owner.id}`);
                }}
              >
                {owner.email}
              </a>
            </span>
          </span>
        }
      />

      <div className="stack-16">
        <Card>
          <div className="row gap-12 align-start">
            <AgentDot color={agent.color} size={56} />
            <dl className="kv">
              <dt>Agent ID</dt>
              <dd className="mono small">{agent.userId}</dd>
              <dt>Created</dt>
              <dd>{dateTime(agent.createdAt)}</dd>
              <dt>Description</dt>
              <dd>{agent.description || <span className="muted">None</span>}</dd>
              <dt>Owner's time zone</dt>
              <dd>{owner.timezone ?? <span className="muted">Not set (UTC)</span>}</dd>
              <dt>Look</dt>
              <dd>
                {agent.color}, eyes {agent.eyes}
              </dd>
            </dl>
          </div>
        </Card>

        <h2 className="section-title flush-top">All time</h2>
        <div className="stat-grid">
          <Stat label="Messages from owner" value={h.ownerMessages} />
          <Stat label="Agent replies" value={h.agentReplies} hint={h.lastMessageAt ? `last ${relative(h.lastMessageAt)}` : "No messages yet"} />
          <Stat label="Reminder posts" value={h.reminderPosts} hint="Posted by the reminders cron" />
          <Stat
            label="Reminders created"
            value={h.remindersCreated}
            hint={`create_reminder calls · ${num(h.remindersCreated30d)} in 30 days`}
          />
          <Stat label="Memory facts saved" value={h.memoryFactsByAgent} hint="add_memory calls still in memory" />
          <Stat label="Chatting since" value={h.firstMessageAt ? date(h.firstMessageAt) : "—"} />
        </div>
        <Card title="Messages per day (30d)">
          <ColumnChart
            valueLabel="messages"
            data={h.messagesByDay.map((d) => ({
              key: d.day,
              label: shortDay.format(new Date(`${d.day}T00:00:00Z`)),
              value: d.owner + d.agent,
            }))}
          />
        </Card>

        <h2 className="section-title">Traced runs (last 30 days)</h2>
        <TracingNote since={h.tracingSince} what="This agent's activity" />
        <div className="stat-grid">
          <Stat label="Traced replies" value={u.runs} hint={`${num(u.modelCalls)} model calls`} />
          <Stat label="Traced tool calls" value={u.toolCalls} hint={u.toolErrors ? `${num(u.toolErrors)} failed` : "None failed"} />
          <Stat label="Fallback replies" value={u.fallbacks} />
          <Stat label="Reminders posted" value={u.remindersPosted} />
        </div>

        <div className="grid-2">
          <Card title="Instructions" aside={<span className="muted small">The owner's system prompt</span>}>
            {agent.instructions ? <pre className="pre-text">{agent.instructions}</pre> : <Empty>No instructions.</Empty>}
          </Card>
          <Card title="Memory" aside={<span className="muted small">{num(agent.memory.length)} / 4,000 chars</span>}>
            {agent.memory ? <pre className="pre-text">{agent.memory}</pre> : <Empty>Nothing remembered yet.</Empty>}
          </Card>
        </div>

        <div className="grid-2">
          <Card title="Traced replies per day">
            <ColumnChart
              valueLabel="replies"
              data={data.runsByDay.map((d) => ({
                key: d.day,
                label: shortDay.format(new Date(`${d.day}T00:00:00Z`)),
                value: d.count,
              }))}
            />
          </Card>
          <Card title="Tools called (traced, 30d)">
            <BarList
              empty={
                h.remindersCreated + h.memoryFactsByAgent > 0
                  ? `No traced tool calls yet. Before tracing, this agent created ${num(h.remindersCreated)} reminder(s) and saved ${num(h.memoryFactsByAgent)} memory fact(s).`
                  : "No traced tool calls yet"
              }
              data={data.toolUsage30d.map((t) => ({ label: toolLabel(t.tool), value: t.count }))}
            />
          </Card>
        </div>

        <Card title={`Chat reminders (${data.reminders.length})`} className="flush">
          {data.reminders.length === 0 ? (
            <Empty>No reminders set by this agent.</Empty>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Reminder</th>
                    <th>Status</th>
                    <th>Next / last time</th>
                    <th>Repeat</th>
                    <th>Time zone</th>
                    <th>Last posted</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reminders.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <div className="strong">{r.title}</div>
                        {r.notes && <div className="muted small">{r.notes}</div>}
                      </td>
                      <td>
                        <Badge tone={REMINDER_STATUS_TONE[r.status] ?? "neutral"}>{r.status}</Badge>
                      </td>
                      <td title={r.remindAt}>{dateTime(r.remindAt)}</td>
                      <td>{r.repeat === "none" ? "Once" : r.repeat}</td>
                      <td className="small">{r.timezone}</td>
                      <td>{r.lastSentAt ? relative(r.lastSentAt) : <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {data.conversations.length === 0 ? (
          <Card title="Chat">
            <Empty>The owner has not opened a chat with this agent.</Empty>
          </Card>
        ) : (
          <ThreadCard
            agentUserId={agent.userId}
            agentName={agent.name}
            conversations={data.conversations}
            tracingSince={h.tracingSince}
          />
        )}
      </div>
      <p className="muted small footnote">
        Viewing this agent and its chat is recorded in {owner.email}'s security log.
      </p>
    </>
  );
}

function ThreadCard(props: {
  agentUserId: string;
  agentName: string;
  conversations: AgentDetail["conversations"];
  tracingSince: string | null;
}) {
  const [conversationId, setConversationId] = useState(props.conversations[0].id);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const base = `/admin/agents/${encodeURIComponent(props.agentUserId)}/conversations/${encodeURIComponent(conversationId)}`;

  useEffect(() => {
    let cancelled = false;
    api<AgentThread>(base)
      .then((page) => {
        if (cancelled) return;
        setMessages([...page.messages].reverse());
        setRuns(page.runs);
        setHasMore(page.hasMore);
        setError(null);
      })
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [base, reloadKey]);

  async function loadOlder() {
    if (messages.length === 0) return;
    setLoading(true);
    try {
      const page = await api<AgentThread>(`${base}?before=${messages[0].seq}`);
      setMessages((current) => [...[...page.messages].reverse(), ...current]);
      setRuns((current) => {
        const seen = new Set(current.map((r) => r.id));
        return [...page.runs.filter((r) => !seen.has(r.id)), ...current];
      });
      setHasMore(page.hasMore);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const runsByReply = new Map<number, AgentRun>();
  const orphanRuns: AgentRun[] = [];
  for (const run of runs) {
    if (run.replySeq !== null) runsByReply.set(run.replySeq, run);
    else orphanRuns.push(run);
  }

  return (
    <Card
      title="Chat and run traces"
      aside={
        <div className="row gap-8">
          {props.conversations.length > 1 && (
            <select
              className="input"
              value={conversationId}
              onChange={(e) => {
                setLoading(true);
                setConversationId(e.target.value);
              }}
              aria-label="Conversation"
            >
              {props.conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {date(c.createdAt)} · {num(c.messages)} messages
                </option>
              ))}
            </select>
          )}
          <button
            className="btn btn-small"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              setReloadKey((k) => k + 1);
            }}
          >
            Refresh
          </button>
        </div>
      }
    >
      {error && <ErrorNote message={error} />}
      {loading && messages.length === 0 ? (
        <Loading />
      ) : messages.length === 0 ? (
        <Empty>No messages yet.</Empty>
      ) : (
        <div className="thread">
          {hasMore && (
            <button className="btn btn-small thread-older" onClick={loadOlder} disabled={loading}>
              {loading ? "Loading…" : "Load older messages"}
            </button>
          )}
          {messages.map((m) => {
            const fromAgent = m.senderId === props.agentUserId;
            const run = runsByReply.get(m.seq);
            return (
              <div key={m.id} className={`thread-item ${fromAgent ? "from-agent" : "from-owner"}`}>
                <div className="thread-meta muted small">
                  {fromAgent ? props.agentName : "Owner"} · {dateTime(m.createdAt)} · #{m.seq}
                </div>
                <div className="bubble">
                  {m.text}
                  {m.audio && (
                    <div className="small">{m.audio.transcription ?? "Not transcribed"}</div>
                  )}
                </div>
                {run ? (
                  <RunCard run={run} />
                ) : (
                  fromAgent && (
                    <div className="muted small untraced">
                      {m.text.startsWith(REMINDER_PREFIX) ? "Reminder post" : "Reply"} · no trace
                      {!props.tracingSince || m.createdAt < props.tracingSince
                        ? " (sent before tracing began)"
                        : ""}
                    </div>
                  )
                )}
              </div>
            );
          })}
          {orphanRuns.length > 0 && (
            <div className="thread-orphans">
              <div className="muted small">Runs that posted no message</div>
              {orphanRuns.map((run) => (
                <RunCard key={run.id} run={run} />
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function RunCard({ run }: { run: AgentRun }) {
  const outcome = OUTCOME[run.outcome] ?? { label: run.outcome, tone: "bad" as const };
  const models = [
    ...new Set(run.steps.flatMap((s) => (s.kind === "model" && s.model ? [s.model] : []))),
  ];
  const tools = run.steps.flatMap((s) => (s.kind === "tool" ? [s] : []));
  return (
    <details className="run-card">
      <summary>
        <span className="row gap-8 wrap">
          <Badge tone={run.trigger === "reminder" ? "accent" : "neutral"}>
            {run.trigger === "reminder" ? "Reminder" : "Reply"}
          </Badge>
          <Badge tone={outcome.tone}>{outcome.label}</Badge>
          {run.trigger === "reply" && (
            <span className="small">
              {num(run.modelCalls)} model call{run.modelCalls === 1 ? "" : "s"} · {num(run.toolCalls)} tool call
              {run.toolCalls === 1 ? "" : "s"}
            </span>
          )}
          {tools.map((t, i) => (
            <Badge key={i} tone={t.ok ? "good" : "bad"}>
              {toolLabel(t.name)}
            </Badge>
          ))}
          <span className="muted small">
            {num(run.durationMs)} ms{models.length > 0 ? ` · ${models.join(", ")}` : ""}
          </span>
        </span>
      </summary>
      <div className="run-steps">
        {run.error && <div className="error-note small">{run.error}</div>}
        {run.steps.length === 0 && <div className="muted small">No model was called.</div>}
        {run.steps.map((step, i) => (
          <StepView key={i} step={step} index={i + 1} />
        ))}
        <div className="muted small">
          Started {dateTime(run.startedAt)}
          {run.answeredSeq !== null && ` · answered message #${run.answeredSeq}`}
        </div>
      </div>
    </details>
  );
}

function StepView({ step, index }: { step: AgentTraceStep; index: number }) {
  if (step.kind === "model") {
    return (
      <div className="step">
        <div className="step-head">
          <span className="step-index">{index}</span>
          <span className="strong">Model call</span>
          <Badge tone={step.ok ? "good" : "bad"}>{step.ok ? "OK" : "Failed"}</Badge>
          <span className="muted small">
            {step.model ?? "unknown model"} · {num(step.ms)} ms
            {step.tokens !== undefined && ` · ${num(step.tokens)} tokens`}
            {step.cost !== undefined && ` · cost ${costWithRand(step.cost)}`}
          </span>
        </div>
        {step.error && <div className="small bad-text">{step.error}</div>}
        {step.toolCalls && step.toolCalls.length > 0 && (
          <div className="small">Asked for: {step.toolCalls.map(toolLabel).join(", ")}</div>
        )}
        {step.text && <pre className="pre-json">{step.text}</pre>}
      </div>
    );
  }
  if (step.kind === "transcription") {
    return (
      <div className="step">
        <div className="step-head">
          <span className="step-index">{index}</span>
          <span className="strong">Voice message transcribed</span>
          <Badge tone={step.ok ? "good" : "bad"}>{step.ok ? "OK" : "Failed"}</Badge>
          <span className="muted small">
            {step.model} · {num(step.ms)} ms
            {step.cost !== undefined && ` · cost ${costWithRand(step.cost)}`}
          </span>
        </div>
        {step.error && <div className="small bad-text">{step.error}</div>}
      </div>
    );
  }
  if (step.kind === "tool") {
    return (
      <div className="step">
        <div className="step-head">
          <span className="step-index">{index}</span>
          <span className="strong">
            Tool: {toolLabel(step.name)} <span className="mono muted small">{step.name}</span>
          </span>
          <Badge tone={step.ok ? "good" : "bad"}>{step.ok ? "OK" : "Failed"}</Badge>
          <span className="muted small">{num(step.ms)} ms</span>
        </div>
        <div className="step-io">
          <div>
            <div className="muted small">Arguments</div>
            <pre className="pre-json">{JSON.stringify(step.args, null, 2)}</pre>
          </div>
          <div>
            <div className="muted small">Result</div>
            <pre className="pre-json">{JSON.stringify(step.result, null, 2)}</pre>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="step">
      <div className="step-head">
        <span className="step-index">{index}</span>
        <span className="strong">Posted reminder</span>
        <span className="muted small">{step.title}</span>
      </div>
      <div className="muted small mono">{step.reminderId}</div>
    </div>
  );
}
