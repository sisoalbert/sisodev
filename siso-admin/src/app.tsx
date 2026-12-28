import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError, getToken, type Me, sessionExpired, setToken } from "./api.ts";
import { Loading } from "./components/ui.tsx";
import { navigate, useRoute } from "./router.ts";
import { AccountingTab } from "./tabs/accounting.tsx";
import { ActivityTab } from "./tabs/activity.tsx";
import { AgentDetailPage } from "./tabs/agent-detail.tsx";
import { AgentsTab } from "./tabs/agents.tsx";
import { CostsTab } from "./tabs/costs.tsx";
import { MessagingTab } from "./tabs/messaging.tsx";
import { OverviewTab } from "./tabs/overview.tsx";
import { SystemTab } from "./tabs/system.tsx";
import { UserDetailPage } from "./tabs/user-detail.tsx";
import { UsersTab } from "./tabs/users.tsx";

const TABS = [
  { path: "/overview", label: "Overview" },
  { path: "/users", label: "Users" },
  { path: "/agents", label: "Agents" },
  { path: "/costs", label: "Costs" },
  { path: "/accounting", label: "Accounting" },
  { path: "/activity", label: "Activity" },
  { path: "/messaging", label: "Messaging" },
  { path: "/system", label: "System" },
] as const;

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(() => getToken() !== null);

  useEffect(() => {
    const onExpired = () => setMe(null);
    sessionExpired.addEventListener("expired", onExpired);
    return () => sessionExpired.removeEventListener("expired", onExpired);
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    api<{ user: Me }>("/admin/me")
      .then((r) => setMe(r.user))
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <Loading />;
  if (!me) return <SignIn onSignedIn={setMe} />;
  return <Shell me={me} onSignOut={() => setMe(null)} />;
}

function SignIn({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { sessionToken } = await api<{ sessionToken: string }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setToken(sessionToken);
      try {
        const { user } = await api<{ user: Me }>("/admin/me");
        onSignedIn(user);
      } catch (err) {
        // Signed in but not an admin: end that session right away.
        await api("/auth/logout", { method: "POST" }).catch(() => undefined);
        setToken(null);
        throw err instanceof ApiError && err.status === 403
          ? new Error("This account doesn't have admin access.")
          : err;
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <form className="card signin-card" onSubmit={submit}>
        <div className="brand">
          <span className="brand-mark">S</span> Siso Admin
        </div>
        <p className="muted">Sign in with an admin account.</p>
        <label className="field">
          <span>Email</span>
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <div className="error-note" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}

function Shell({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const route = useRoute();
  const [, section, id] = route.split("/");

  async function signOut() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    setToken(null);
    onSignOut();
  }

  let page;
  if (section === "users" && id) page = <UserDetailPage id={decodeURIComponent(id)} me={me} />;
  else if (section === "users") page = <UsersTab />;
  else if (section === "agents" && id) page = <AgentDetailPage id={decodeURIComponent(id)} />;
  else if (section === "agents") page = <AgentsTab />;
  else if (section === "costs") page = <CostsTab />;
  else if (section === "accounting") page = <AccountingTab />;
  else if (section === "activity") page = <ActivityTab />;
  else if (section === "messaging") page = <MessagingTab />;
  else if (section === "system") page = <SystemTab me={me} />;
  else page = <OverviewTab />;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">S</span> Siso Admin
        </div>
        <nav>
          {TABS.map((t) => (
            <a
              key={t.path}
              href={`#${t.path}`}
              className={`nav-item ${`/${section || "overview"}` === t.path ? "is-active" : ""}`}
              onClick={(e) => {
                e.preventDefault();
                navigate(t.path);
              }}
            >
              {t.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="small truncate" title={me.email}>
            {me.email}
          </div>
          <button className="link-btn small" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="content">{page}</main>
    </div>
  );
}
