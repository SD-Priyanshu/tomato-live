import { useState } from "react";
import { AdminDashboard } from "./dashboards/AdminDashboard";
import { CustomerDashboard } from "./dashboards/CustomerDashboard";
import { RestaurantDashboard } from "./dashboards/RestaurantDashboard";
import { RiderDashboard } from "./dashboards/RiderDashboard";
import { DashboardShell } from "./components/ui";
import { Login } from "./Login";
import type { Role, Session } from "./types";

const sessionKey = "tomato-live-session";

function getInitialSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(sessionKey);
    if (!raw) return null;
    const session = JSON.parse(raw) as Session;
    if (session.token && session.actor?.id && session.actor?.role) return session;
  } catch {
    sessionStorage.removeItem(sessionKey);
  }
  return null;
}

function defaultSection(role: Role): string {
  if (role === "CUSTOMER") return "overview";
  if (role === "RESTAURANT") return "kitchen";
  if (role === "RIDER") return "dispatch";
  return "operations";
}

export function ManualApp() {
  const [session, setSession] = useState<Session | null>(getInitialSession);
  const [section, setSection] = useState(() => (session ? defaultSection(session.actor.role) : "overview"));

  const signIn = (next: Session) => {
    sessionStorage.setItem(sessionKey, JSON.stringify(next));
    setSection(defaultSection(next.actor.role));
    setSession(next);
  };

  const signOut = () => {
    sessionStorage.removeItem(sessionKey);
    setSession(null);
    setSection("overview");
  };

  if (!session)
    return (
      <>
        <Login onLogin={signIn} />
      </>
    );

  return (
    <>
      <DashboardShell session={session} active={section} onNavigate={setSection} onSignOut={signOut}>
        {session.actor.role === "CUSTOMER" && (
          <CustomerDashboard session={session} section={section} onNavigate={setSection} />
        )}
        {session.actor.role === "RESTAURANT" && <RestaurantDashboard session={session} section={section} />}
        {session.actor.role === "RIDER" && <RiderDashboard session={session} section={section} />}
        {session.actor.role === "ADMIN" && <AdminDashboard session={session} section={section} />}
      </DashboardShell>
    </>
  );
}
