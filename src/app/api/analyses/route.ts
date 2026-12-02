import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { runAnalysis } from "@/lib/server/analysis";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = route(async (req) => {
  await requirePermission("viewAnalyses");
  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  const sql = await db();
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const rows = await sql`
    select id, title, status, created_by, created_at, finalized_by, finalized_at, final_role_name, duration_ms,
           llm->>'status' as llm_status,
           result->'input'->'valid' as tcodes,
           (result->'stats'->>'candidateRoleCount')::int as candidate_roles,
           (result->'stats'->>'objectFieldCount')::int as object_fields,
           (select count(distinct item_key)::int from decisions d where d.analysis_id = a.id) as decided
    from analyses a
    where ${q ? sql`(title ilike ${like} or created_by ilike ${like} or result->'input'->>'valid' ilike ${like})` : sql`true`}
    order by created_at desc limit 200`;
  return ok({ analyses: rows });
});

const Create = z.object({
  transactions: z.union([z.string().max(20000), z.array(z.string().max(100)).max(2000)]),
  title: z.string().trim().max(120).default(""),
});

export const POST = route(async (req) => {
  const s = await requirePermission("createAnalysis");
  const b = await body(req, Create);
  const id = await runAnalysis(b.transactions, b.title, s.username);
  return ok({ id }, { status: 201 });
});
