import "server-only";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { can, loginRequired, OPEN_SESSION, SESSION_COOKIE, SESSION_HOURS, signSession, verifySession, type Permission, type Session } from "../session";
import { HttpError } from "./db";
import { authSecret } from "./secret";

export async function getSession(): Promise<Session | null> {
  if (!loginRequired()) return OPEN_SESSION;
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySession(token, await authSecret());
}

/** Any signed-in user, even one who still has to change the initial password. */
export async function requireSignedIn(): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, "Not signed in");
  return s;
}

export async function requirePermission(p: Permission): Promise<Session> {
  const s = await requireSignedIn();
  if (s.mustChangePassword) throw new HttpError(403, "Change the initial password first (you will be redirected).");
  if (!can(s, p)) throw new HttpError(403, `Your role does not allow this action (${p})`);
  return s;
}

export async function sessionCookie(s: Session) {
  const token = await signSession(s, await authSecret());
  return {
    name: SESSION_COOKIE,
    value: token,
    options: { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: SESSION_HOURS * 3600 },
  };
}

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12);
}

export async function checkPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export function passwordProblems(pw: string): string[] {
  const p: string[] = [];
  if (pw.length < 12) p.push("at least 12 characters");
  if (!/[A-Z]/.test(pw)) p.push("an upper-case letter");
  if (!/[a-z]/.test(pw)) p.push("a lower-case letter");
  if (!/[0-9]/.test(pw)) p.push("a digit");
  return p;
}
