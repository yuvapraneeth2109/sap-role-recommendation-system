import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { currentDecisions, getAnalysis } from "@/lib/server/analysis";

export const dynamic = "force-dynamic";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  await requirePermission("viewAnalyses");
  const { id } = await params;
  const a = await getAnalysis(id);
  return ok({ recommendations: a.result.recommendations, historicalOnly: a.result.historicalOnly, decisions: await currentDecisions(id) });
});
