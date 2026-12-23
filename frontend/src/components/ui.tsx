import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity, Boxes, ChefHat, CircleHelp, ClipboardList, Compass, LayoutDashboard,
  LogOut, MapPinned, Menu, RefreshCw, ShoppingBag, Truck, X
} from "lucide-react";
import { api } from "../api";
import type { Role, Session } from "../types";

export interface NavItem {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
}

const navigation: Record<Role, NavItem[]> = {
  CUSTOMER: [
    { id: "overview", label: "Overview", icon: LayoutDashboard },
    { id: "order", label: "Order food", icon: ShoppingBag },
    { id: "orders", label: "My orders", icon: ClipboardList },
    { id: "support", label: "Order support", icon: CircleHelp }
  ],
  RESTAURANT: [
    { id: "kitchen", label: "Kitchen queue", icon: ChefHat },
    { id: "orders", label: "Order history", icon: ClipboardList }
  ],
  RIDER: [
    { id: "dispatch", label: "Dispatch offers", icon: Compass },
    { id: "route", label: "My route", icon: MapPinned }
  ],
  ADMIN: [
    { id: "operations", label: "Command center", icon: LayoutDashboard },
    { id: "dispatch", label: "Dispatch health", icon: Activity }
  ]
};

const roleTitle: Record<Role, string> = {
  CUSTOMER: "Customer",
  RESTAURANT: "Restaurant",
  RIDER: "Rider",
  ADMIN: "Operations"
};

export function DashboardShell({
  session, active, onNavigate, onSignOut, children
}: {
  session: Session;
  active: string;
  onNavigate: (id: string) => void;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  const items = navigation[session.actor.role];

  useEffect(() => {
    let activeRequest = true;
    const check = () => {
      void api<{ ready: boolean }>("/health/ready")
        .then((result) => { if (activeRequest) setReady(result.ready); })
        .catch(() => { if (activeRequest) setReady(false); });
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => {
      activeRequest = false;
      window.clearInterval(timer);
    };
  }, []);

  const navigate = (id: string) => {
    onNavigate(id);
    setMenuOpen(false);
  };

  return (
    <div className="app-shell">
      {menuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <div className="brand-mark"><span /></div>
          <div>
            <div className="brand-name">tomato<span>.</span></div>
            <div className="brand-caption">LIVE OPERATIONS</div>
          </div>
          <button className="icon-button mobile-close" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <div className="role-switcher">
          <div className="role-icon">
            {session.actor.role === "CUSTOMER" ? <ShoppingBag size={17} />
              : session.actor.role === "RESTAURANT" ? <ChefHat size={17} />
                : session.actor.role === "RIDER" ? <Truck size={17} /> : <Boxes size={17} />}
          </div>
          <div className="role-copy"><strong>{roleTitle[session.actor.role]} portal</strong><span>Tomato Live demo</span></div>
          <span className="role-caret">⌄</span>
        </div>
        <nav className="primary-nav" aria-label="Main navigation">
          <div className="workspace-label nav-label">MENU</div>
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-link ${active === item.id ? "nav-link-active" : ""}`}
                onClick={() => navigate(item.id)}
              >
                <Icon size={18} strokeWidth={1.8} /><span>{item.label}</span>
                {active === item.id && <span className="nav-active-mark" />}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-tip">
            <div className="tip-icon"><Activity size={17} /></div>
            <strong>Every order, in motion.</strong>
            <span>Live dispatch with real-time delivery signals.</span>
          </div>
          <div className="profile-row">
            <div className="avatar">{roleTitle[session.actor.role].slice(0, 1)}</div>
            <div className="profile-copy"><strong>{roleTitle[session.actor.role]}</strong><span>id · {session.actor.id.slice(0, 8)}</span></div>
            <button className="icon-button logout-button" onClick={onSignOut} title="Sign out" aria-label="Sign out"><LogOut size={17} /></button>
          </div>
        </div>
      </aside>
      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-button mobile-menu" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
            <div className="breadcrumb"><span>Tomato Live</span><b>/</b><strong>{items.find((item) => item.id === active)?.label ?? roleTitle[session.actor.role]}</strong></div>
          </div>
          <div className="topbar-right">
            <a className="docs-link" href="/docs" target="_blank" rel="noreferrer">API docs <span>↗</span></a>
            <div className={`system-status ${ready ? "system-online" : ready === false ? "system-offline" : ""}`}>
              <span className="status-dot" />{ready ? "All systems ready" : ready === false ? "Service unavailable" : "Checking"}
            </div>
            <button className="icon-button top-logout" onClick={onSignOut} title="Sign out" aria-label="Sign out"><LogOut size={17} /></button>
          </div>
        </header>
        <div className="page-content">{children}</div>
      </main>
    </div>
  );
}

export function PageHeading({
  eyebrow, title, description, action
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

export function StatCard({
  label, value, detail, icon: Icon, tone = "red"
}: {
  label: string;
  value: string | number;
  detail: string;
  icon: typeof Activity;
  tone?: "red" | "green" | "gold" | "dark";
}) {
  return (
    <article className="stat-card">
      <div className={`stat-icon stat-${tone}`}><Icon size={19} /></div>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      <div className="stat-detail">{detail}</div>
    </article>
  );
}

export function StatusPill({ status }: { status: string }) {
  const normalized = status.toLowerCase().replaceAll("_", " ");
  return <span className={`status-pill status-${status.toLowerCase()}`}>{normalized}</span>;
}

export function LoadingState({ label = "Loading live data" }: { label?: string }) {
  return <div className="loading-state"><span className="spinner" /><span>{label}</span></div>;
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><ShoppingBag size={21} /></div>
      <strong>{title}</strong>
      <p>{body}</p>
      {action}
    </div>
  );
}

export function Notice({
  children, tone = "error", onDismiss
}: {
  children: ReactNode;
  tone?: "error" | "success" | "info";
  onDismiss?: () => void;
}) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : "status"}>
      <span>{children}</span>
      {onDismiss && <button className="notice-dismiss" onClick={onDismiss} aria-label="Dismiss"><X size={15} /></button>}
    </div>
  );
}

export function RefreshButton({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return (
    <button className="button button-outline button-small" onClick={onClick} disabled={busy}>
      <RefreshCw size={15} className={busy ? "spin-icon" : ""} /> Refresh
    </button>
  );
}

export function formatMoney(minor: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 2
  }).format(minor / 100);
}

export function formatTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function statusLabel(status: string): string {
  return status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}
