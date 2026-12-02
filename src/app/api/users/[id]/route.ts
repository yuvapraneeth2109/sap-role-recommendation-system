import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { hashPassword, passwordProblems, requirePermission } from "@/lib/server/auth";
import { db, HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { checkSod, RoleList } from "@/lib/server/users";

const Patch = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  roles: RoleList.optional(),
  active: z.boolean().optional(),
  password: z.string().max(200).optional(),
  unlock: z.boolean().optional(),
});

export const PATCH = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("manageUsers");
  const { id } = await params;
  const b = await body(req, Patch);
  const sql = await db();
  const [u] = await sql`select * from users where id = ${id}`;
  if (!u) throw new HttpError(404, "User not found");
  if (u.id === s.sub && (b.active === false || (b.roles && !b.roles.includes("app_admin"))))
    throw new HttpError(422, "You cannot deactivate yourself or remove your own administrator role");
  if (b.roles) await checkSod(b.roles);
  if (b.password !== undefined) {
    const pw = passwordProblems(b.password);
    if (pw.length) throw new HttpError(422, `Password needs ${pw.join(", ")}`);
  }
  await sql`
    update users set
      display_name = ${b.displayName ?? u.display_name},
      roles = ${b.roles ?? u.roles},
      active = ${b.active ?? u.active},
      password_hash = ${b.password ? await hashPassword(b.password) : u.password_hash},
      must_change_password = ${b.password ? true : u.must_change_password},
      failed_attempts = ${b.unlock ? 0 : u.failed_attempts},
      locked_until = ${b.unlock ? null : u.locked_until},
      updated_at = now()
    where id = ${id}`;
  await audit(s.username, "user.update", "user", id, { username: u.username, roles: b.roles, active: b.active, passwordChanged: !!b.password, unlocked: !!b.unlock });
  return ok({ ok: true });
});
