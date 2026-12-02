import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { hashPassword, passwordProblems, requirePermission } from "@/lib/server/auth";
import { db, HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { checkSod, RoleList } from "@/lib/server/users";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  await requirePermission("manageUsers");
  const sql = await db();
  return ok({ users: await sql`select id, username, display_name, roles, active, locked_until, created_at, updated_at from users order by username` });
});

const Create = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "3-40 characters: a-z 0-9 . _ -"),
  displayName: z.string().trim().min(1).max(80),
  password: z.string().max(200),
  roles: RoleList,
});

export const POST = route(async (req) => {
  const s = await requirePermission("manageUsers");
  const b = await body(req, Create);
  const pw = passwordProblems(b.password);
  if (pw.length) throw new HttpError(422, `Password needs ${pw.join(", ")}`);
  await checkSod(b.roles);
  const sql = await db();
  const [exists] = await sql`select 1 from users where username = ${b.username}`;
  if (exists) throw new HttpError(409, "Username already exists");
  const [u] = await sql`insert into users (username, display_name, password_hash, roles, must_change_password) values (${b.username}, ${b.displayName}, ${await hashPassword(b.password)}, ${b.roles}, true) returning id`;
  await audit(s.username, "user.create", "user", u.id, { username: b.username, roles: b.roles });
  return ok({ id: u.id }, { status: 201 });
});
