import { z } from "zod";
import type { AppConfig } from "./config.ts";
import {
  PROMPT_VERSION,
  valueKey,
  type AuthValue,
  type LlmSuggestion,
  type Recommendation,
  type RecommendationType,
  type RiskFlag,
  RISK_FLAG_LABELS,
} from "./types.ts";

// Retrieval-augmented generation contract (spec §5).
// Retrieval is deterministic SQL over the uploaded SAP tables; the model only ever sees
// the filtered evidence below and must answer in a strict schema that is validated here.

const MAX_VALUES_IN_PROMPT = 12;
const MAX_ROLES_PER_VALUE = 8;

export interface RoleAliasMap {
  toAlias: Map<string, string>;
  fromAlias: Map<string, string>;
}

export function buildRoleAliases(roles: string[], mode: AppConfig["llm"]["roleIdentity"]): RoleAliasMap {
  const toAlias = new Map<string, string>();
  const fromAlias = new Map<string, string>();
  roles.forEach((r, i) => {
    const a = mode === "names" ? r : `R${i + 1}`;
    toAlias.set(r, a);
    fromAlias.set(a, r);
  });
  return { toAlias, fromAlias };
}

export const SYSTEM_PROMPT = `You are an SAP security role-design assistant (PFCG / SU24 expert) working for an SAP Security Administrator.
The application has ALREADY retrieved and filtered the evidence from the customer's SAP tables:
- USOBT_C (SU24 check-indicator/proposal data) defines which authorization objects and fields apply to the input transactions.
- AGR_1251 values of historical roles that contain the input transactions, with counts, coverage and a deterministic evidence score.
Your job: for every item, choose the values to recommend FROM THE SUPPLIED EVIDENCE and explain why in one or two sentences.

STRICT RULES — violating any rule makes your whole answer invalid:
1. Only use the objects and fields listed in "items". Never add, rename or invent authorization objects or fields.
2. suggested_values must be copied exactly from that item's "historical_values" or "su24_proposals". A value not in the evidence may only be given with recommendation_type "manual_review".
3. Never convert a blank value into "*". Never widen a value or a range.
4. Treat "*", pattern wildcards and broad ranges as elevated risk: include the matching risk_flags.
5. confidence_label must be copied from "app_suggestion.confidence". The application calculates confidence; you only explain it.
6. supporting_roles may only contain role identifiers listed for that item.
7. Do not invent organizational values (company codes, plants, sales orgs). "$" values are organizational-level placeholders.
8. Prefer values within the SU24 proposal. Values flagged EXCEEDS_SU24_PROPOSAL came from other transactions in the historical roles.
9. If the evidence is conflicting or weak, use recommendation_type "manual_review" and say what the administrator should check.
10. Answer with ONE JSON object only, no markdown.

JSON schema:
{"recommendations":[{"id":"<item id>","object":"<object>","field":"<field>","suggested_values":[{"low":"<value>","high":"<value or empty>"}],"recommendation_type":"historical_consensus|usobt_proposal|alternative|manual_review","reason":"<short evidence-based explanation>","supporting_roles":["<role id>"],"confidence_label":"High|Medium|Low","risk_flags":["<flag>"]}],
 "role_name_suggestions":[{"name":"<ROLE NAME>","explanation":"<why>"}]}
Allowed risk_flags: ${Object.keys(RISK_FLAG_LABELS).join(", ")}.`;

export interface PromptBatch {
  items: Recommendation[];
  idByKey: Map<string, string>;
  keyById: Map<string, string>;
  includeNames: boolean;
}

export function batchRecommendations(recs: Recommendation[], size: number): PromptBatch[] {
  const batches: PromptBatch[] = [];
  // S_TCODE is deterministic by definition, never sent to the model
  const eligible = recs.filter((r) => !(r.object === "S_TCODE" && r.field === "TCD"));
  for (let i = 0; i < eligible.length; i += size) {
    const items = eligible.slice(i, i + size);
    const idByKey = new Map<string, string>();
    const keyById = new Map<string, string>();
    items.forEach((r, j) => {
      const id = `I${i + j + 1}`;
      idByKey.set(r.key, id);
      keyById.set(id, r.key);
    });
    batches.push({ items, idByKey, keyById, includeNames: i === 0 });
  }
  if (batches.length === 0) batches.push({ items: [], idByKey: new Map(), keyById: new Map(), includeNames: true });
  return batches;
}

export interface NamingPromptContext {
  rules: string;
  configured: boolean;
  historicalRoleNames: string[];
  ruleBased: string[];
}

export function buildUserPayload(
  batch: PromptBatch,
  ctx: {
    analysisId: string;
    createdAt: string;
    inputTcodes: string[];
    aliases: RoleAliasMap;
    naming: NamingPromptContext | null;
  },
): string {
  const items = batch.items.map((r) => ({
    id: batch.idByKey.get(r.key),
    object: r.object,
    field: r.field,
    required_by_transactions: r.tcodes,
    su24_proposals: r.proposals.map((p) => ({ low: p.low, high: p.high, transactions: p.tcodes })),
    eligible_roles: r.eligibleRoleCount,
    roles_with_values: r.relevantRoleCount,
    historical_values: r.values.slice(0, MAX_VALUES_IN_PROMPT).map((v) => ({
      low: v.low,
      high: v.high,
      roles: v.roleCount,
      records: v.records,
      consistency_pct: v.consistencyPct,
      role_coverage_pct: v.roleCoveragePct,
      transaction_coverage_pct: v.tcodeCoveragePct,
      supporting_transactions: v.tcodes,
      in_su24_proposal: v.inProposal,
      evidence_score: v.evidenceScore,
      flags: v.flags,
      supporting_roles: v.roles.slice(0, MAX_ROLES_PER_VALUE).map((role) => ctx.aliases.toAlias.get(role) ?? role),
    })),
    app_suggestion: {
      type: r.deterministic.type,
      values: r.deterministic.suggested,
      confidence: r.deterministic.confidence,
      evidence_score: r.deterministic.evidenceScore,
      flags: r.deterministic.flags,
    },
  }));
  const payload: Record<string, unknown> = {
    analysis_id: ctx.analysisId,
    timestamp: ctx.createdAt,
    prompt_version: PROMPT_VERSION,
    input_transactions: ctx.inputTcodes,
    items,
  };
  if (batch.includeNames && ctx.naming) {
    payload.role_naming = {
      naming_rules_configured: ctx.naming.configured,
      rules: ctx.naming.rules,
      historical_role_names: ctx.naming.historicalRoleNames,
      rule_based_examples: ctx.naming.ruleBased,
      instruction:
        "Suggest up to 3 role names that follow the rules (max 30 characters, upper case). Explain each in one sentence. If rules are not configured, still follow the historical pattern.",
    };
  } else {
    payload.role_naming = null;
  }
  return JSON.stringify(payload);
}

// ---------------------------------------------------------------------------
// Response validation
// ---------------------------------------------------------------------------

const ValueSchema = z.object({ low: z.coerce.string(), high: z.coerce.string().optional().default("") });
const ItemSchema = z.object({
  id: z.string().optional(),
  object: z.string(),
  field: z.string(),
  suggested_values: z.array(ValueSchema).max(100),
  recommendation_type: z.enum(["historical_consensus", "usobt_proposal", "alternative", "manual_review"]),
  reason: z.string().max(2000),
  supporting_roles: z.array(z.string()).max(200).default([]),
  confidence_label: z.string().optional().default(""),
  risk_flags: z.array(z.string()).max(20).default([]),
});
const ResponseSchema = z.object({
  recommendations: z.array(ItemSchema).max(500),
  role_name_suggestions: z.array(z.object({ name: z.string().max(60), explanation: z.string().max(1000) })).max(10).optional().default([]),
});

export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object in model output");
  return JSON.parse(t.slice(start, end + 1));
}

export interface ValidationOutcome {
  batchError: string | null;
  suggestions: Map<string, LlmSuggestion>;
  itemErrors: Map<string, string[]>;
  notes: string[];
  names: { name: string; explanation: string }[];
}

export function validateLlmResponse(text: string, batch: PromptBatch, aliases: RoleAliasMap): ValidationOutcome {
  const out: ValidationOutcome = { batchError: null, suggestions: new Map(), itemErrors: new Map(), notes: [], names: [] };
  let json: unknown;
  try {
    json = extractJson(text);
  } catch (e) {
    out.batchError = `Malformed JSON: ${(e as Error).message}`;
    return out;
  }
  const parsed = ResponseSchema.safeParse(json);
  if (!parsed.success) {
    out.batchError = `Schema validation failed: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`;
    return out;
  }

  const byKey = new Map(batch.items.map((r) => [r.key, r]));
  // Guardrail: any object/field outside the supplied scope invalidates the whole answer.
  const outOfScope = parsed.data.recommendations.filter((i) => !byKey.has(`${i.object.trim()}|${i.field.trim()}`));
  if (outOfScope.length) {
    out.batchError = `Model returned object/field outside the supplied USOBT_C scope: ${outOfScope
      .slice(0, 5)
      .map((i) => `${i.object}/${i.field}`)
      .join(", ")}`;
    return out;
  }

  const knownFlags = new Set(Object.keys(RISK_FLAG_LABELS));
  for (const item of parsed.data.recommendations) {
    const key = `${item.object.trim()}|${item.field.trim()}`;
    const rec = byKey.get(key)!;
    const errors: string[] = [];
    if (item.id && batch.keyById.get(item.id) && batch.keyById.get(item.id) !== key) {
      errors.push(`Item id ${item.id} does not belong to ${rec.object}/${rec.field}`);
    }
    if (out.suggestions.has(key)) {
      out.notes.push(`Duplicate answer for ${rec.object}/${rec.field} ignored`);
      continue;
    }
    const allowed = new Map<string, AuthValue>();
    for (const v of rec.values) allowed.set(valueKey(v), v);
    for (const p of rec.proposals) allowed.set(valueKey(p), p);

    const values: AuthValue[] = item.suggested_values.map((v) => ({ low: v.low.trim(), high: (v.high ?? "").trim() }));
    const unsupported = values.filter((v) => !allowed.has(valueKey(v)));
    let type = item.recommendation_type as RecommendationType;
    if (unsupported.length && type !== "manual_review") {
      errors.push(`Unsupported value(s) not in the evidence: ${unsupported.map((v) => (v.high ? `${v.low}-${v.high}` : v.low || "(blank)")).join(", ")}`);
    }
    const supportedRoles: string[] = [];
    const itemAliases = new Set(rec.values.flatMap((v) => v.roles.map((r) => aliases.toAlias.get(r) ?? r)));
    for (const a of item.supporting_roles) {
      if (itemAliases.has(a) && aliases.fromAlias.has(a)) supportedRoles.push(aliases.fromAlias.get(a)!);
      else out.notes.push(`Removed unknown supporting role "${a}" for ${rec.object}/${rec.field}`);
    }
    if (item.confidence_label && item.confidence_label !== rec.deterministic.confidence) {
      out.notes.push(`Model confidence "${item.confidence_label}" for ${rec.object}/${rec.field} ignored; application score is ${rec.deterministic.confidence}`);
    }
    if (errors.length) {
      out.itemErrors.set(key, errors);
      continue;
    }
    // The model may add risk flags but never remove the application's flags.
    const flags = new Set<RiskFlag>(rec.deterministic.flags);
    for (const v of values) {
      const ev = rec.values.find((x) => valueKey(x) === valueKey(v));
      ev?.flags.forEach((f) => flags.add(f));
    }
    for (const f of item.risk_flags) if (knownFlags.has(f)) flags.add(f as RiskFlag);
    if (unsupported.length || values.length === 0) type = "manual_review";

    out.suggestions.set(key, {
      type,
      suggested: values,
      reason: item.reason.trim(),
      supportingRoles: [...new Set(supportedRoles)],
      riskFlags: [...flags],
      llmConfidenceLabel: item.confidence_label || undefined,
    });
  }
  out.names = parsed.data.role_name_suggestions.map((n) => ({ name: n.name.trim().toUpperCase(), explanation: n.explanation.trim() }));
  return out;
}
