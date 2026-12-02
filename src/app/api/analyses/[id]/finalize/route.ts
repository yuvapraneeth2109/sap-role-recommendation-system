import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { currentDecisions, getAnalysis } from "@/lib/server/analysis";
import { db, HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  const s = await requirePermission("decide");
  const { id } = await params;
  const a = await getAnalysis(id);
  if (a.status === "finalized") throw new HttpError(409, "Already finalized");
  const decisions = await currentDecisions(id);
  const undecided = a.result.recommendations.filter((r) => !decisions[r.key]).map((r) => `${r.object}/${r.field}`);
  const problems: string[] = [];
  if (undecided.length) problems.push(`${undecided.length} recommendation(s) have no decision: ${undecided.slice(0, 10).join(", ")}${undecided.length > 10 ? "…" : ""}`);
  const name = decisions["ROLE_NAME"];
  if (!name || name.action === "reject" || !name.roleName) problems.push("No role name has been selected");
  if (problems.length) throw new HttpError(422, "The analysis cannot be finalized yet", problems);
  const sql = await db();
  await sql`update analyses set status = 'finalized', finalized_by = ${s.username}, finalized_at = now(), final_role_name = ${name!.roleName ?? null} where id = ${id} and status <> 'finalized'`;
  await audit(s.username, "analysis.finalize", "analysis", id, { roleName: name!.roleName, decisions: Object.keys(decisions).length });
  return ok({ ok: true });
});
