import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { hashPassword, passwordProblems, requirePermission } from "@/lib/server/auth";
import { db, HttpError } from "@/lib/server/db";
import { getConfig } from "@/lib/server/config-store";
import { audit } from "@/lib/server/audit";

export const dynamic = "force-dynamic";

export const RoleList = z.array(z.enum(["security_admin", "app_admin", "auditor"])).min(1).max(3);

export async function checkSod(roles: string[]) {
  const { config } = await getConfig();
  if (!config.sod.allowCombinedAdminAndApprover && roles.includes("app_admin") && roles.includes("security_admin"))
    throw new HttpError(422, "Segregation of duties: one user cannot be both Application Administrator and Security Administrator (approver). Create two separate accounts.");
}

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
  const [u] = await sql`insert into users (username, display_name, password_hash, roles) values (${b.username}, ${b.displayName}, ${await hashPassword(b.password)}, ${b.roles}) returning id`;
  await audit(s.username, "user.create", "user", u.id, { username: b.username, roles: b.roles });
  return ok({ id: u.id }, { status: 201 });
});
