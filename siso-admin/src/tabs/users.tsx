import { useEffect, useState } from "react";
import { type AdminUser, api, type Role, type UserList } from "../api.ts";
import { Avatar, Badge, Card, Empty, ErrorNote, Loading, PageHeader, useAsync } from "../components/ui.tsx";
import { cost, country, date, dollars, num, platformLabel, randOf, relative } from "../format.ts";
import { navigate } from "../router.ts";

const PAGE_SIZE = 25;

export function UsersTab() {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [role, setRole] = useState<"" | Role>("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(query.trim());
      setPage(0);
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const { data, error, loading, reload } = useAsync(() => {
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
      sort,
    });
    if (debounced) params.set("q", debounced);
    if (role) params.set("role", role);
    return api<UserList>(`/admin/users?${params}`);
  }, [debounced, role, sort, page]);

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader title="Users" subtitle={data ? `${num(data.total)} matching accounts` : "All accounts"} />
      <div className="filters">
        <input
          className="input grow"
          type="search"
          placeholder="Search email or username"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search users"
        />
        <select
          className="input"
          value={role}
          onChange={(e) => {
            setRole(e.target.value as "" | Role);
            setPage(0);
          }}
          aria-label="Role"
        >
          <option value="">All roles</option>
          <option value="admin">Admins</option>
          <option value="user">Users</option>
        </select>
        <select
          className="input"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value);
            setPage(0);
          }}
          aria-label="Sort"
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="last_seen">Recently active</option>
          <option value="email">Email A–Z</option>
        </select>
      </div>

      {error && <ErrorNote message={error} onRetry={reload} />}
      <Card className="flush">
        {!data && loading ? (
          <Loading />
        ) : data && data.users.length === 0 ? (
          <Empty>No users match.</Empty>
        ) : (
          data && (
            <div className="table-scroll">
              <table className={`table ${loading ? "is-stale" : ""}`}>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Role</th>
                    <th>Sign-in</th>
                    <th>Signed up</th>
                    <th>Last seen</th>
                    <th>From</th>
                    <th className="num">AI this month</th>
                    <th className="num">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((u) => (
                    <UserRow key={u.id} user={u} />
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </Card>

      {data && data.total > PAGE_SIZE && (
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
    </>
  );
}

function UserRow({ user: u }: { user: AdminUser }) {
  const open = () => navigate(`/users/${u.id}`);
  return (
    <tr
      className="clickable"
      onClick={open}
      onKeyDown={(e) => e.key === "Enter" && open()}
      tabIndex={0}
    >
      <td>
        <div className="user-cell">
          <Avatar url={u.avatarUrl} label={u.username ?? u.email} />
          <div>
            <div className="strong">{u.email}</div>
            <div className="muted small">@{u.username ?? "—"}</div>
          </div>
        </div>
      </td>
      <td>{u.role === "admin" ? <Badge tone="accent">Admin</Badge> : <span className="muted">User</span>}</td>
      <td>
        <div className="row gap-4 wrap">
          {u.hasPassword && <Badge>Password</Badge>}
          {u.googleLinked && <Badge>Google</Badge>}
          {!u.emailVerified && <Badge tone="warn">Unverified</Badge>}
        </div>
      </td>
      <td title={u.createdAt}>{date(u.createdAt)}</td>
      <td title={u.lastSeenAt ?? ""}>{u.lastSeenAt ? relative(u.lastSeenAt) : <span className="muted">No session</span>}</td>
      <td>
        {u.signup.platform ? (
          <span>
            {platformLabel(u.signup.platform)}
            <span className="muted"> · {country(u.signup.country)}</span>
          </span>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="num">
        {u.ai ? (
          <>
            {cost(u.ai.spent)} <span className="muted">of {dollars(u.ai.limitCents)}</span>
            <div className="muted small">
              {randOf(u.ai.spent, u.ai.limitCents / 100)}
            </div>
            {u.ai.spent * 100 >= u.ai.limitCents && (
              <div>
                <Badge tone="warn">Limit reached</Badge>
              </div>
            )}
          </>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="num">{num(u.noteCount)}</td>
    </tr>
  );
}
