import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { currentDecisions, decisionHistory, existingRoleNameSet, getAnalysis } from "@/lib/server/analysis";
import { db, HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { isBroadRange, isFullWildcard } from "@/lib/engine/scoring";
import { validateRoleName } from "@/lib/engine/naming";
import { valueKey } from "@/lib/engine/types";

export const dynamic = "force-dynamic";

const Value = z.object({ low: z.string().max(100).transform((s) => s.trim()), high: z.string().max(100).default("").transform((s) => s.trim()) });
const Decide = z.object({
  itemKey: z.string().min(3).max(120),
  action: z.enum(["accept", "edit", "reject"]),
  values: z.array(Value).max(200).nullable().default(null),
  roleName: z.string().trim().toUpperCase().max(40).nullable().default(null),
  comment: z.string().trim().max(2000).default(""),
  wildcardAcknowledged: z.boolean().default(false),
});

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  await requirePermission("viewAnalyses");
  const { id } = await params;
  return ok({ current: await currentDecisions(id), history: await decisionHistory(id) });
});

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("decide");
  const { id } = await params;
  const d = await body(req, Decide);
  const a = await getAnalysis(id);
  if (a.status === "finalized") throw new HttpError(409, "Analysis is finalized; decisions are locked.");
  const cfg = a.config_snapshot;
  const auditDetails: Record<string, unknown> = { itemKey: d.itemKey, action: d.action };

  if (d.itemKey === "ROLE_NAME") {
    if (d.action !== "reject" && !d.roleName) throw new HttpError(422, "A role name is required");
    if (d.roleName) {
      const v = validateRoleName(d.roleName, cfg, await existingRoleNameSet());
      auditDetails.roleName = d.roleName;
      auditDetails.compliance = v;
      if (!v.compliant && !d.comment) throw new HttpError(422, `This name is ${v.provisional ? "provisional (no naming rules configured)" : "not compliant"}: ${v.issues.join("; ") || "no rules"}. Add a comment to justify selecting it.`);
    }
  } else {
    const rec = a.result.recommendations.find((r) => r.key === d.itemKey);
    if (!rec) throw new HttpError(404, "Unknown recommendation item");
    if (d.action === "reject") {
      if (!d.comment) throw new HttpError(422, "A comment is required when rejecting a recommendation");
    } else {
      if (!d.values) throw new HttpError(422, "Values are required for accept/edit");
      const risky = d.values.filter((v) => isFullWildcard(v) || isBroadRange(v));
      if (risky.length && !d.wildcardAcknowledged) throw new HttpError(422, "Wildcard or broad-range values require explicit acknowledgement");
      const known = new Set([...rec.values.map(valueKey), ...rec.proposals.map(valueKey)]);
      const unsupported = d.values.filter((v) => !known.has(valueKey(v)));
      if (unsupported.length && !d.comment) throw new HttpError(422, "Values outside the historical/SU24 evidence require a comment");
      auditDetails.values = d.values;
      auditDetails.unsupportedValues = unsupported;
    }
  }

  const sql = await db();
  await sql`
    insert into decisions (analysis_id, item_key, action, values, role_name, comment, wildcard_acknowledged, reviewer)
    values (${id}, ${d.itemKey}, ${d.action}, ${d.values ? sql.json(d.values as never) : null}, ${d.roleName}, ${d.comment}, ${d.wildcardAcknowledged}, ${s.username})`;
  await audit(s.username, `decision.${d.action}`, "analysis", id, { ...auditDetails, comment: d.comment, wildcardAcknowledged: d.wildcardAcknowledged });
  return ok({ current: await currentDecisions(id) });
});
