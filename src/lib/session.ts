import { jwtVerify, SignJWT } from "jose";
import type { UserRole } from "./engine/types";

// Edge-safe session token helpers (used by middleware and route handlers).

export const SESSION_COOKIE = "sap_rr_session";
export const SESSION_HOURS = 8;

export interface Session {
  sub: string;
  username: string;
  displayName: string;
  roles: UserRole[];
}

function secret(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET must be set to at least 32 characters");
  return new TextEncoder().encode(s);
}

export async function signSession(s: Session): Promise<string> {
  return new SignJWT({ username: s.username, displayName: s.displayName, roles: s.roles })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(s.sub)
    .setIssuedAt()
    .setIssuer("sap-role-recommendation")
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(secret());
}

export async function verifySession(token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { issuer: "sap-role-recommendation", algorithms: ["HS256"] });
    if (!payload.sub || typeof payload.username !== "string" || !Array.isArray(payload.roles)) return null;
    return {
      sub: payload.sub,
      username: payload.username,
      displayName: String(payload.displayName ?? payload.username),
      roles: payload.roles as UserRole[],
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
