import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { getAnalysis } from "@/lib/server/analysis";

export const dynamic = "force-dynamic";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  await requirePermission("viewAnalyses");
  const { id } = await params;
  const a = await getAnalysis(id);
  return ok({ candidateRoles: a.result.candidateRoles, tcodeStatus: a.result.tcodeStatus, rolesMissingInAgr1251: a.result.rolesMissingInAgr1251 });
});
