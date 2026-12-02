import { NextResponse } from "next/server";
import { z } from "zod";
import { db, HttpError } from "@/lib/server/db";
import { body, route } from "@/lib/server/http";
import { checkPassword, hashPassword, sessionCookie } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";

const Login = z.object({ username: z.string().trim().min(1).max(60), password: z.string().min(1).max(200) });
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const DEFAULT_ADMIN_PASSWORD = "admin";

export const POST = route(async (req) => {
  const { username, password } = await body(req, Login);
  const uname = username.toLowerCase();
  const sql = await db();

  // First run: while no users exist, admin / admin (or BOOTSTRAP_ADMIN_PASSWORD if set) creates the
  // Application Administrator. The default password must be changed immediately after signing in.
  const [{ n }] = await sql`select count(*)::int n from users`;
  if (n === 0) {
    const boot = process.env.BOOTSTRAP_ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
    if (uname !== "admin" || password !== boot) throw new HttpError(401, "Invalid username or password");
    await sql`
      insert into users (username, display_name, password_hash, roles, must_change_password)
      values ('admin', 'Application Administrator', ${await hashPassword(boot)}, ${["app_admin"]}, ${boot === DEFAULT_ADMIN_PASSWORD})
      on conflict (username) do nothing`;
    await audit("admin", "user.bootstrap", "user", "admin", { defaultPassword: boot === DEFAULT_ADMIN_PASSWORD });
  }

  const [u] = await sql`select * from users where username = ${uname}`;
  if (!u || !u.active) {
    await checkPassword(password, "$2b$12$kXbcyxy6/i9AYXWW/TQGdugXWdh1Koius0qrUBtChEbd5T5fTWINe"); // timing equalizer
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
  const mustChangePassword = u.must_change_password === true;
  const c = await sessionCookie({ sub: u.id, username: u.username, displayName: u.display_name, roles: u.roles, mustChangePassword });
  await audit(u.username, "auth.login", "user", u.id, {});
  const res = NextResponse.json({ ok: true, mustChangePassword, user: { username: u.username, displayName: u.display_name, roles: u.roles } });
  res.cookies.set(c.name, c.value, c.options);
  return res;
});
