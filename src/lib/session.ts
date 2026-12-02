import { jwtVerify, SignJWT } from "jose";
import type { UserRole } from "./engine/types";

// Session token helpers. The signing secret is passed in by the server (env AUTH_SECRET,
// or an auto-generated secret stored in the database), so nothing has to be configured by hand.

export const SESSION_COOKIE = "sap_rr_session";
export const SESSION_HOURS = 8;

export interface Session {
  sub: string;
  username: string;
  displayName: string;
  roles: UserRole[];
  mustChangePassword: boolean;
  openAccess?: boolean;
}

/** Login is off unless AUTH_MODE=login is set. In open mode everyone acts as one administrator. */
export function loginRequired(): boolean {
  return (process.env.AUTH_MODE || "").toLowerCase() === "login";
}

export const OPEN_SESSION: Session = {
  sub: "open-access",
  username: "admin",
  displayName: "Administrator",
  roles: ["security_admin", "app_admin", "auditor"],
  mustChangePassword: false,
  openAccess: true,
};

export async function signSession(s: Session, secret: Uint8Array): Promise<string> {
  return new SignJWT({ username: s.username, displayName: s.displayName, roles: s.roles, mcp: s.mustChangePassword })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(s.sub)
    .setIssuedAt()
    .setIssuer("sap-role-recommendation")
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(secret);
}

export async function verifySession(token: string | undefined, secret: Uint8Array): Promise<Session | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { issuer: "sap-role-recommendation", algorithms: ["HS256"] });
    if (!payload.sub || typeof payload.username !== "string" || !Array.isArray(payload.roles)) return null;
    return {
      sub: payload.sub,
      username: payload.username,
      displayName: String(payload.displayName ?? payload.username),
      roles: payload.roles as UserRole[],
      mustChangePassword: payload.mcp === true,
    };
  } catch {
    return null;
  }
}

export const PERMISSIONS = {
  uploadData: ["security_admin"],
  createAnalysis: ["security_admin"],
  decide: ["security_admin"],
  export: ["security_admin", "auditor"],
  viewAnalyses: ["security_admin", "auditor", "app_admin"],
  viewData: ["security_admin", "auditor", "app_admin"],
  configure: ["app_admin"],
  manageUsers: ["app_admin"],
  viewAudit: ["auditor", "app_admin", "security_admin"],
} satisfies Record<string, UserRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(session: Pick<Session, "roles"> | null, p: Permission): boolean {
  if (!session) return false;
  return session.roles.some((r) => (PERMISSIONS[p] as UserRole[]).includes(r));
}
