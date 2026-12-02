import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { existingRoleNameSet, getAnalysis } from "@/lib/server/analysis";
import { db, HttpError } from "@/lib/server/db";
import { historicalPatternName, inferNamingContext, ruleBasedName, validateRoleName } from "@/lib/engine/naming";
import { audit } from "@/lib/server/audit";

const Refresh = z.object({
  overrides: z.object({ module: z.string().max(12).optional(), process: z.string().max(20).optional(), access: z.string().max(5).optional() }).default({}),
  checkName: z.string().trim().toUpperCase().max(40).optional(),
});

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("decide");
  const { id } = await params;
  const b = await body(req, Refresh);
  const a = await getAnalysis(id);
  if (a.status === "finalized") throw new HttpError(409, "Analysis is finalized");
  const cfg = a.config_snapshot;
  const existing = await existingRoleNameSet();
  if (b.checkName) return ok({ validation: validateRoleName(b.checkName, cfg, existing) });

  const r = a.result;
  const inferred = inferNamingContext(r.candidateRoles, r.input.valid, r.recommendations);
  const ctx = {
    module: (b.overrides.module || inferred.module).toUpperCase(),
    process: (b.overrides.process || inferred.process).toUpperCase(),
    access: (b.overrides.access ?? inferred.access).toUpperCase(),
  };
  const names = [ruleBasedName(ctx, cfg, existing)];
  const hp = historicalPatternName(r.candidateRoles, cfg, existing);
  if (hp) names.push(hp);
  const llmNames = r.roleNames.filter((n) => n.source === "llm").map((n) => ({ ...n, validation: validateRoleName(n.name, cfg, existing) }));
  r.roleNames = [...names, ...llmNames];
  const sql = await db();
  await sql`update analyses set result = jsonb_set(result, '{roleNames}', ${sql.json(r.roleNames as never)}) where id = ${id}`;
  await audit(s.username, "analysis.role_names_refreshed", "analysis", id, { ctx });
  return ok({ roleNames: r.roleNames, context: ctx });
});
