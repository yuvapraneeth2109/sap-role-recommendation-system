"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import { can, type Permission, type Session } from "@/lib/session";

const SessionCtx = createContext<Session | null>(null);

export function useSession() {
  return useContext(SessionCtx);
}

export function useCan(p: Permission) {
  return can(useSession(), p);
}

const ROLE_LABEL: Record<string, string> = {
  security_admin: "Security Administrator",
  app_admin: "Application Administrator",
  auditor: "Auditor",
};

export function Shell({ session, children }: { session: Session; children: ReactNode }) {
  const path = usePathname();
  const link = (href: string, label: string, show = true) =>
    show ? (
      <Link href={href} className={(href === "/" ? path === "/" : href === "/analyses" ? path.startsWith(href) && path !== "/analyses/new" : path.startsWith(href)) ? "active" : ""}>
        {label}
      </Link>
    ) : null;

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <SessionCtx.Provider value={session}>
      <div className="shell">
        <nav className="nav" aria-label="Main">
          <div className="brand">
            <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden>
              <rect width="32" height="32" rx="7" fill="#12395a" />
              <path d="M9 21V11h6.5a3.5 3.5 0 0 1 0 7H9m7 0 5 3" stroke="#5eead4" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div>
              Role Recommendation
              <small>SAP security · advisory</small>
            </div>
          </div>
          {link("/", "Dashboard")}
          <div className="section">Analysis</div>
          {link("/analyses/new", "New analysis", can(session, "createAnalysis"))}
          {link("/analyses", "Analysis history")}
          <div className="section">Administration</div>
          {link("/data", "Data sources")}
          {link("/config", "Configuration")}
          {link("/audit", "Audit log", can(session, "viewAudit"))}
          {link("/users", "Users", can(session, "manageUsers"))}
          <div className="me">
            <div style={{ color: "#fff" }}>{session.displayName}</div>
            <div>{session.roles.map((r) => ROLE_LABEL[r] ?? r).join(", ")}</div>
            {session.openAccess ? (
              <div style={{ marginTop: 6, color: "#f2d29a" }}>Open access — no login</div>
            ) : (
              <button className="sm" onClick={logout}>
                Sign out
              </button>
            )}
          </div>
        </nav>
        <main className="main" id="main">
          {children}
        </main>
      </div>
    </SessionCtx.Provider>
  );
}
