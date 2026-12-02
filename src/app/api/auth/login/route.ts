import { NextResponse } from "next/server";
import { z } from "zod";
import { db, HttpError } from "@/lib/server/db";
import { body, route } from "@/lib/server/http";
import { checkPassword, hashPassword } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { SESSION_COOKIE, SESSION_HOURS, signSession } from "@/lib/session";

const Login = z.object({ username: z.string().trim().min(1).max(60), password: z.string().min(1).max(200) });
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export const POST = route(async (req) => {
  const { username, password } = await body(req, Login);
  const uname = username.toLowerCase();
  const sql = await db();

  // First-run bootstrap: while no users exist, "admin" + BOOTSTRAP_ADMIN_PASSWORD creates the Application Administrator.
  const [{ n }] = await sql`select count(*)::int n from users`;
  if (n === 0) {
    const boot = process.env.BOOTSTRAP_ADMIN_PASSWORD || "";
    if (boot.length < 12) throw new HttpError(503, "First-time setup: set BOOTSTRAP_ADMIN_PASSWORD (min 12 characters) in Vercel environment variables, redeploy, then sign in as 'admin'.");
    if (uname !== "admin" || password !== boot) throw new HttpError(401, "Invalid username or password");
    await sql`insert into users (username, display_name, password_hash, roles) values ('admin', 'Application Administrator', ${await hashPassword(boot)}, ${["app_admin"]}) on conflict (username) do nothing`;
    await audit("admin", "user.bootstrap", "user", "admin", {});
  }

  const [u] = await sql`select * from users where username = ${uname}`;
  if (!u || !u.active) {
    await checkPassword(password, "$2a$12$C6UzMDM.H6dfI/f/IKcEeO5r6fG5o1M3c1J8L6m1z6m6S5d6K7x2a"); // timing equalizer
    throw new HttpError(401, "Invalid username or password");
  }
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw new HttpError(429, "Account temporarily locked after failed attempts. Try again later.");
  if (!(await checkPassword(password, u.password_hash))) {
    const failed = u.failed_attempts + 1;
    await sql`update users set failed_attempts = ${failed}, locked_until = ${failed >= MAX_FAILED ? sql`now() + ${`${LOCK_MINUTES} minutes`}::interval` : null} where id = ${u.id}`;
    await audit(uname, "auth.login_failed", "user", u.id, { failed });
    throw new HttpError(401, "Invalid username or password");
  }
  await sql`update users set failed_attempts = 0, locked_until = null where id = ${u.id}`;
  const token = await signSession({ sub: u.id, username: u.username, displayName: u.display_name, roles: u.roles });
  await audit(u.username, "auth.login", "user", u.id, {});
  const res = NextResponse.json({ ok: true, user: { username: u.username, displayName: u.display_name, roles: u.roles } });
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: SESSION_HOURS * 3600 });
  return res;
});
