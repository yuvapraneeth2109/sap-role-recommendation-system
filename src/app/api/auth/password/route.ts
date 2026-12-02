import { NextResponse } from "next/server";
import { z } from "zod";
import { db, HttpError } from "@/lib/server/db";
import { body, route } from "@/lib/server/http";
import { checkPassword, hashPassword, passwordProblems, requireSignedIn, sessionCookie } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";

const Change = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) });

export const POST = route(async (req) => {
  const s = await requireSignedIn();
  const b = await body(req, Change);
  const sql = await db();
  const [u] = await sql`select * from users where id = ${s.sub}`;
  if (!u || !u.active) throw new HttpError(401, "Not signed in");
  if (!(await checkPassword(b.currentPassword, u.password_hash))) throw new HttpError(422, "Current password is wrong");
  if (b.newPassword === b.currentPassword) throw new HttpError(422, "The new password must be different");
  const problems = passwordProblems(b.newPassword);
  if (problems.length) throw new HttpError(422, `New password needs ${problems.join(", ")}`);
  await sql`update users set password_hash = ${await hashPassword(b.newPassword)}, must_change_password = false, updated_at = now() where id = ${u.id}`;
  await audit(u.username, "auth.password_changed", "user", u.id, {});
  const c = await sessionCookie({ sub: u.id, username: u.username, displayName: u.display_name, roles: u.roles, mustChangePassword: false });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(c.name, c.value, c.options);
  return res;
});
