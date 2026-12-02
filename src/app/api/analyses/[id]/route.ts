import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { currentDecisions, getAnalysis } from "@/lib/server/analysis";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  await requirePermission("viewAnalyses");
  const { id } = await params;
  const a = await getAnalysis(id);
  const { candidateRoles, recommendations, ...summary } = a.result;
  const sql = await db();
  const calls = await sql`select batch, attempt, provider, model, prompt_version, status, validation_errors, latency_ms, created_at from llm_calls where analysis_id = ${id} order by id desc limit 50`;
  return ok({
    id: a.id,
    title: a.title,
    status: a.status,
    createdBy: a.created_by,
    createdAt: a.created_at,
    finalizedBy: a.finalized_by,
    finalizedAt: a.finalized_at,
    finalRoleName: a.final_role_name,
    datasetRefs: a.dataset_refs,
    configVersion: a.config_version,
    algorithmVersion: a.algorithm_version,
    durationMs: a.duration_ms,
    llm: a.llm,
    llmCalls: calls,
    summary,
    counts: { candidateRoles: candidateRoles.length, recommendations: recommendations.length },
    decisions: await currentDecisions(id),
  });
});
