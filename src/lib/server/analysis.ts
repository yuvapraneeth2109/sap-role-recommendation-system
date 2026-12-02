import "server-only";
import { parseTcodeInput } from "../engine/normalize";
import { buildRecommendations, buildScope, rankCandidateRoles } from "../engine/scoring";
import { historicalPatternName, inferNamingContext, ruleBasedName } from "../engine/naming";
import {
  ALGORITHM_VERSION,
  type AnalysisResult,
  type AnalysisWarning,
  type Decision,
  type HistoricalValueRow,
  type RoleNameSuggestion,
  type UsobtRow,
} from "../engine/types";
import type { AppConfig } from "../engine/config";
import { db, HttpError } from "./db";
import { getConfig } from "./config-store";
import { activeDatasets, type DatasetRow } from "./datasets";
import { audit } from "./audit";

const MAX_CANDIDATE_ROLES_FOR_EVIDENCE = 3000;

export interface DatasetRef {
  id: string;
  kind: string;
  label: string;
  fileName: string;
  extractDate: string | null;
  activatedAt: string | null;
  rowCount: number;
}

function ref(d: DatasetRow): DatasetRef {
  return { id: d.id, kind: d.kind, label: d.label, fileName: d.file_name, extractDate: d.extract_date, activatedAt: d.activated_at, rowCount: d.row_count };
}

export async function runAnalysis(rawInput: string | string[], title: string, actor: string): Promise<string> {
  const started = Date.now();
  const input = parseTcodeInput(rawInput);
  if (input.valid.length === 0) throw new HttpError(422, "No valid transaction codes in the input", input.rejected);

  const active = await activeDatasets();
  if (!active.AGR_TCODES) throw new HttpError(422, "No active AGR_TCODES dataset. Upload it under Data sources first.");
  if (!active.USOBT_C) throw new HttpError(422, "No active USOBT_C dataset. Upload it under Data sources first.");
  const { version: configVersion, config } = await getConfig();
  const sql = await db();
  const tc = input.valid;
  const warnings: AnalysisWarning[] = [];

  // 1) Role discovery: every role containing ANY input transaction (AC-01, AC-02)
  const roleRows = await sql`
    select role, array_agg(distinct tcode order by tcode) as matched
    from agr_tcodes where dataset_id = ${active.AGR_TCODES.id} and tcode = any(${tc}::text[])
    group by role`;
  let matches = roleRows.map((r) => ({ role: r.role as string, matchedTcodes: r.matched as string[] }));
  if (matches.length > MAX_CANDIDATE_ROLES_FOR_EVIDENCE) {
    matches.sort((a, b) => b.matchedTcodes.length - a.matchedTcodes.length || a.role.localeCompare(b.role));
    warnings.push({
      code: "CANDIDATES_LIMITED",
      severity: "warning",
      message: `${matches.length} roles contain the input transactions; the ${MAX_CANDIDATE_ROLES_FOR_EVIDENCE} with the most matches are used as evidence.`,
    });
    matches = matches.slice(0, MAX_CANDIDATE_ROLES_FOR_EVIDENCE);
  }
  const roleNames = matches.map((m) => m.role);
  const sizes = roleNames.length
    ? await sql`select role, count(distinct tcode)::int n from agr_tcodes where dataset_id = ${active.AGR_TCODES.id} and role = any(${roleNames}::text[]) group by role`
    : [];
  const sizeByRole = new Map(sizes.map((s) => [s.role as string, s.n as number]));

  // 2) USOBT_C scope (AC-03)
  const usobtRows = (await sql`
    select tcode, object, field, low, high from usobt_c
    where dataset_id = ${active.USOBT_C.id} and tcode = any(${tc}::text[]) and type = any(${config.usobt.includedTypes}::text[])`) as unknown as UsobtRow[];
  // If the extract has no TYPE column, rows were stored with an empty type — accept them too.
  const usobtNoType =
    usobtRows.length === 0
      ? ((await sql`select tcode, object, field, low, high from usobt_c where dataset_id = ${active.USOBT_C.id} and tcode = any(${tc}::text[]) and type = ''`) as unknown as UsobtRow[])
      : [];
  const scope = buildScope([...usobtRows, ...usobtNoType]);

  // 3) Historical values from AGR_1251, restricted to candidate roles and the USOBT_C object-field scope (AC-04)
  let hist: HistoricalValueRow[] = [];
  let historicalOnly: AnalysisResult["historicalOnly"] = [];
  let rolesMissing: string[] = [];
  let rolesWith1251: Set<string> | null = null;
  if (!active.AGR_1251) {
    warnings.push({
      code: "NO_AGR_1251",
      severity: "error",
      message: "No AGR_1251 dataset is loaded. Recommendations fall back to USOBT_C proposals only, with Low confidence and mandatory manual review.",
    });
  } else if (roleNames.length && scope.length) {
    const objs = scope.map((s) => s.object);
    const fields = scope.map((s) => s.field);
    hist = (await sql`
      with scope as (select * from unnest(${objs}::text[], ${fields}::text[]) as s(object, field)),
           cand as (select unnest(${roleNames}::text[]) as role)
      select a.object, a.field, a.low, a.high, a.role, count(*)::int as records
      from agr_1251 a
      join scope s on s.object = a.object and s.field = a.field
      join cand c on c.role = a.role
      where a.dataset_id = ${active.AGR_1251.id} and not a.deleted
        and (a.object <> 'S_TCODE' or a.low = any(${tc}::text[]) or a.low like '%*%')
      group by 1, 2, 3, 4, 5`) as unknown as HistoricalValueRow[];

    const scopeObjects = [...new Set(objs)];
    historicalOnly = (await sql`
      with cand as (select unnest(${roleNames}::text[]) as role)
      select a.object, count(distinct a.role)::int as "roleCount", count(*)::int as records
      from agr_1251 a join cand c on c.role = a.role
      where a.dataset_id = ${active.AGR_1251.id} and not a.deleted and a.object <> all(${scopeObjects}::text[])
      group by 1 order by 2 desc, 1 limit 100`) as unknown as AnalysisResult["historicalOnly"];

    const missing = await sql`
      select c.role from unnest(${roleNames}::text[]) as c(role)
      where not exists (select 1 from agr_1251 a where a.dataset_id = ${active.AGR_1251.id} and a.role = c.role)`;
    rolesMissing = missing.map((m) => m.role as string).sort();
    rolesWith1251 = new Set(roleNames.filter((r) => !rolesMissing.includes(r)));
    if (rolesMissing.length)
      warnings.push({
        code: "ROLES_MISSING_IN_AGR_1251",
        severity: "warning",
        message: `${rolesMissing.length} candidate role(s) exist in AGR_TCODES but have no AGR_1251 records (composite roles or incomplete extract).`,
      });
  }

  // 4) Rank candidates and aggregate evidence
  const candidates = rankCandidateRoles(
    matches.map((m) => ({ ...m, roleTcodeCount: sizeByRole.get(m.role) ?? m.matchedTcodes.length })),
    tc.length,
    scope,
    hist,
    rolesWith1251,
    config,
  );
  const recommendations = buildRecommendations(scope, candidates, hist, config);

  const tcodeStatus = tc.map((t) => ({
    tcode: t,
    rolesFound: candidates.filter((c) => c.matchedTcodes.includes(t)).length,
    inUsobt: scope.some((s) => s.tcodes.includes(t)),
    objectFieldCount: scope.filter((s) => s.tcodes.includes(t)).length,
  }));
  for (const s of tcodeStatus) {
    if (!s.inUsobt)
      warnings.push({
        code: "NO_USOBT_MAPPING",
        severity: "error",
        message: `${s.tcode}: no USOBT_C (SU24) data${active.USOBT_C.quality?.warnings?.some((w) => w.code === "POSSIBLE_TRUNCATION") ? " — the USOBT_C extract looks truncated" : ""}. No objects or values are predicted for this transaction.`,
      });
    if (s.rolesFound === 0)
      warnings.push({ code: "NO_ROLES", severity: "warning", message: `${s.tcode}: no historical role contains this transaction. Manual review required.` });
  }
  for (const d of Object.values(active)) {
    if (!d) continue;
    const base = d.extract_date ?? d.activated_at;
    if (!base) continue;
    const ageDays = Math.floor((Date.now() - new Date(base).getTime()) / 86400000);
    if (ageDays > config.data.freshnessDays)
      warnings.push({ code: "DATA_STALE", severity: "warning", message: `${d.kind} snapshot is ${ageDays} days old (threshold ${config.data.freshnessDays}).` });
    for (const w of d.quality?.warnings ?? []) if (w.severity === "error") warnings.push({ code: `DATASET_${w.code}`, severity: "error", message: `${d.kind}: ${w.message}` });
  }
  if (!config.naming.configured)
    warnings.push({ code: "NAMING_NOT_CONFIGURED", severity: "warning", message: "Role-naming rules are not configured. All role names are provisional and cannot be marked compliant." });

  // 5) Role names (rule-based + historical pattern). LLM names are added by the LLM step.
  const existing = await existingRoleNames(active.AGR_TCODES.id);
  const ctx = inferNamingContext(candidates, tc, recommendations);
  const names: RoleNameSuggestion[] = [ruleBasedName(ctx, config, existing)];
  const hp = historicalPatternName(candidates, config, existing);
  if (hp) names.push(hp);

  const result: AnalysisResult = {
    algorithmVersion: ALGORITHM_VERSION,
    input,
    tcodeStatus,
    candidateRoles: candidates,
    scope,
    recommendations,
    historicalOnly,
    rolesMissingInAgr1251: rolesMissing,
    roleNames: names,
    warnings,
    stats: {
      candidateRoleCount: candidates.length,
      objectFieldCount: recommendations.length,
      historicalRecordCount: hist.reduce((a, h) => a + h.records, 0),
      durationMs: Date.now() - started,
    },
  };

  const refs = Object.values(active).filter(Boolean).map((d) => ref(d!));
  const [row] = await sql`
    insert into analyses (title, status, created_by, input, dataset_refs, config_version, config_snapshot, algorithm_version, result, duration_ms, llm)
    values (${title || tc.slice(0, 5).join(", ")}, 'completed', ${actor}, ${sql.json({ raw: rawInput, ...input } as never)},
            ${sql.json(refs as never)}, ${configVersion}, ${sql.json(config as never)}, ${ALGORITHM_VERSION},
            ${sql.json(result as never)}, ${result.stats.durationMs},
            ${sql.json({ status: config.llm.enabled ? "pending" : "disabled" } as never)})
    returning id`;
  await audit(actor, "analysis.create", "analysis", row.id, {
    tcodes: tc,
    rejected: input.rejected.length,
    candidateRoles: candidates.length,
    objectFields: recommendations.length,
    datasets: refs.map((r) => r.id),
    configVersion,
    algorithmVersion: ALGORITHM_VERSION,
  });
  return row.id as string;
}

async function existingRoleNames(agrTcodesId: string): Promise<Set<string>> {
  const sql = await db();
  const rows = await sql`select distinct role from agr_tcodes where dataset_id = ${agrTcodesId}`;
  return new Set(rows.map((r) => r.role as string));
}

export async function existingRoleNameSet(): Promise<Set<string> | null> {
  const active = await activeDatasets();
  return active.AGR_TCODES ? existingRoleNames(active.AGR_TCODES.id) : null;
}

export interface AnalysisRecord {
  id: string;
  title: string;
  status: "completed" | "failed" | "finalized";
  created_by: string;
  created_at: string;
  input: { raw: unknown };
  dataset_refs: DatasetRef[];
  config_version: number;
  config_snapshot: AppConfig;
  algorithm_version: string;
  result: AnalysisResult;
  llm: LlmState;
  duration_ms: number;
  finalized_by: string | null;
  finalized_at: string | null;
  final_role_name: string | null;
}

export interface LlmState {
  status: "not_run" | "pending" | "disabled" | "running" | "completed" | "partial" | "failed" | "unavailable";
  provider?: string;
  model?: string;
  promptVersion?: string;
  startedAt?: string;
  finishedAt?: string;
  message?: string;
  notes?: string[];
  validationFailures?: string[];
}

export async function getAnalysis(id: string): Promise<AnalysisRecord> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, "Analysis not found");
  const sql = await db();
  const [a] = await sql`select * from analyses where id = ${id}`;
  if (!a) throw new HttpError(404, "Analysis not found");
  return a as unknown as AnalysisRecord;
}

export async function currentDecisions(id: string): Promise<Record<string, Decision>> {
  const sql = await db();
  const rows = await sql`
    select distinct on (item_key) item_key, action, values, role_name, comment, wildcard_acknowledged, reviewer, decided_at
    from decisions where analysis_id = ${id} order by item_key, id desc`;
  return Object.fromEntries(
    rows.map((r) => [
      r.item_key,
      {
        itemKey: r.item_key,
        action: r.action,
        values: r.values,
        roleName: r.role_name,
        comment: r.comment,
        wildcardAcknowledged: r.wildcard_acknowledged,
        reviewer: r.reviewer,
        decidedAt: r.decided_at,
      } satisfies Decision,
    ]),
  );
}

export async function decisionHistory(id: string) {
  const sql = await db();
  return sql`select id, item_key, action, values, role_name, comment, wildcard_acknowledged, reviewer, decided_at from decisions where analysis_id = ${id} order by id desc limit 1000`;
}
