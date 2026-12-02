import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  await requirePermission("viewAudit");
  const p = new URL(req.url).searchParams;
  const actor = p.get("actor")?.trim() || null;
  const action = p.get("action")?.trim() || null;
  const entityId = p.get("entityId")?.trim() || null;
  const before = Number(p.get("before")) || null;
  const sql = await db();
  const rows = await sql`
    select id, at, actor, action, entity, entity_id, details from audit_log
    where ${actor ? sql`actor = ${actor}` : sql`true`}
      and ${action ? sql`action like ${action.replace(/[%_]/g, "") + "%"}` : sql`true`}
      and ${entityId ? sql`entity_id = ${entityId}` : sql`true`}
      and ${before ? sql`id < ${before}` : sql`true`}
    order by id desc limit 200`;
  return ok({ entries: rows });
});
