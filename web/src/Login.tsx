import { useState } from "react";
import type { FormEvent } from "react";
import { ArrowRight, ChefHat, CircleCheck, Compass, ShieldCheck, ShoppingBag, Truck } from "lucide-react";
import { api, getErrorMessage } from "./api";
import type { Role, Session } from "./types";

const demoAccounts: Array<{ role: Role; label: string; email: string; icon: typeof ShoppingBag }> = [
  { role: "CUSTOMER", label: "Customer", email: "customer@tomato.local", icon: ShoppingBag },
  { role: "RESTAURANT", label: "Restaurant", email: "restaurant@tomato.local", icon: ChefHat },
  { role: "RIDER", label: "Rider", email: "rider@tomato.local", icon: Truck },
  { role: "ADMIN", label: "Admin", email: "admin@tomato.local", icon: ShieldCheck }
];

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const chooseDemo = (account: typeof demoAccounts[number]) => {
    setEmail(account.email);
    setPassword("tomato-demo-123");
    setError("");
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await api<Session>("/api/auth/login", undefined, {
        method: "POST",
        body: JSON.stringify({ email, password })
      });
      onLogin(session);
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-page">
      <section className="login-visual">
        <div className="login-top-brand">
          <div className="brand-mark"><span /></div>
          <span className="brand-name">tomato<span>.</span></span>
          <span className="brand-live">LIVE</span>
        </div>
        <div className="visual-copy">
          <span className="hero-kicker"><span className="hero-kicker-dot" /> DELIVERY, IN MOTION</span>
          <h1>Good food.<br /><em>Better</em> delivered.</h1>
          <p>One live workspace for every order, every kitchen, every rider on the road.</p>
        </div>
        <div className="visual-route-card">
          <div className="route-card-top"><span className="route-pulse" /> ORDER LIFECYCLE <span className="route-code">API + WORKER</span></div>
          <div className="route-track">
            <div className="route-node route-node-done"><CircleCheck size={17} /></div>
            <div className="route-line route-line-done" />
            <div className="route-node route-node-active"><Compass size={17} /></div>
            <div className="route-line" />
            <div className="route-node route-node-muted"><ShoppingBag size={16} /></div>
          </div>
          <div className="route-captions"><span>Authenticated</span><strong>Real-time events</strong><span>Role-scoped</span></div>
          <div className="route-eta"><span>Backend-backed workflows</span><strong>PostgreSQL · Redis · SSE</strong></div>
        </div>
        <div className="visual-footnote"><span>Built for the whole delivery journey</span><span>01 — 04</span></div>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <div className="login-heading">
            <div className="login-mobile-mark"><div className="brand-mark"><span /></div></div>
            <span className="eyebrow">WELCOME TO TOMATO LIVE</span>
            <h2>Sign in to your workspace</h2>
            <p>Use your role-specific demo account to explore live operations.</p>
          </div>
          <div className="demo-heading"><span>QUICK DEMO ACCESS</span><span className="demo-password-hint">Password: tomato-demo-123</span></div>
          <div className="demo-grid">
            {demoAccounts.map((account) => {
              const Icon = account.icon;
              return (
                <button key={account.role} className={`demo-account ${email === account.email ? "demo-account-selected" : ""}`} onClick={() => chooseDemo(account)}>
                  <span className="demo-account-icon"><Icon size={17} /></span>
                  <span>{account.label}</span>
                </button>
              );
            })}
          </div>
          <form onSubmit={submit} className="login-form">
            <label htmlFor="login-email">Email address</label>
            <input id="login-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@tomato.local" required />
            <div className="password-label-row"><label htmlFor="login-password">Password</label><span>JWT-secured session</span></div>
            <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required />
            {error && <div className="login-error" role="alert">{error}</div>}
            <button type="submit" className="button button-primary login-submit" disabled={busy}>
              {busy ? <span className="spinner spinner-white" /> : <>Sign in securely <ArrowRight size={17} /></>}
            </button>
          </form>
          <div className="login-security"><ShieldCheck size={15} /> Authenticated against the live Tomato API</div>
          <div className="login-footer"><span>© Tomato Live</span><span>Operations, made visible.</span></div>
        </div>
      </section>
    </main>
  );
}
