import "server-only";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { can, SESSION_COOKIE, verifySession, type Permission, type Session } from "../session";
import { HttpError } from "./db";

export async function getSession(): Promise<Session | null> {
  const jar = await cookies();
  return verifySession(jar.get(SESSION_COOKIE)?.value);
}

export async function requirePermission(p: Permission): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, "Not signed in");
  if (!can(s, p)) throw new HttpError(403, `Your role does not allow this action (${p})`);
  return s;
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
