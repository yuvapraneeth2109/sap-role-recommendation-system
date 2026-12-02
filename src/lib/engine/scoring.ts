import type { AppConfig } from "./config.ts";
import {
  ACK_REQUIRED_FLAGS,
  displayValue,
  valueKey,
  type AuthValue,
  type CandidateRole,
  type ConfidenceLabel,
  type DeterministicSuggestion,
  type HistoricalValueRow,
  type ProposalValue,
  type Recommendation,
  type RiskFlag,
  type ScopeEntry,
  type UsobtRow,
  type ValueEvidence,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Step 3: USOBT_C scope
// ---------------------------------------------------------------------------

export function buildScope(rows: UsobtRow[]): ScopeEntry[] {
  const map = new Map<string, { object: string; field: string; tcodes: Set<string>; proposals: Map<string, ProposalValue> }>();
  for (const r of rows) {
    const key = `${r.object}|${r.field}`;
    let e = map.get(key);
    if (!e) {
      e = { object: r.object, field: r.field, tcodes: new Set(), proposals: new Map() };
      map.set(key, e);
    }
    e.tcodes.add(r.tcode);
    const vk = valueKey(r);
    const p = e.proposals.get(vk);
    if (p) {
      if (!p.tcodes.includes(r.tcode)) p.tcodes.push(r.tcode);
    } else {
      e.proposals.set(vk, { low: r.low, high: r.high, tcodes: [r.tcode] });
    }
  }
  return [...map.values()]
    .map((e) => ({
      object: e.object,
      field: e.field,
      tcodes: [...e.tcodes].sort(),
      proposals: [...e.proposals.values()].sort((a, b) => a.low.localeCompare(b.low) || a.high.localeCompare(b.high)),
    }))
    .sort((a, b) => a.object.localeCompare(b.object) || a.field.localeCompare(b.field));
}

// ---------------------------------------------------------------------------
// Value semantics
// ---------------------------------------------------------------------------

export const isBlank = (v: AuthValue) => v.low === "" && v.high === "";
export const isOrgPlaceholder = (v: AuthValue) => v.low.startsWith("$");
export const isFullWildcard = (v: AuthValue) => v.low === "*" || v.high === "*";
export const isPatternWildcard = (v: AuthValue) => !isFullWildcard(v) && (v.low.includes("*") || v.high.includes("*"));

const LOWEST = /^(0+|A)?$/;
const HIGHEST = /^([9]+|[Z]+|[Z9]+)$/i;
export const isBroadRange = (v: AuthValue) => v.high !== "" && LOWEST.test(v.low) && HIGHEST.test(v.high);

/** A proposal only constrains values when it is concrete (not blank, not an org-level placeholder). */
export function isConstrainingProposal(p: AuthValue): boolean {
  return !isBlank(p) && !isOrgPlaceholder(p);
}

function patternMatches(pattern: string, value: string): boolean {
  if (pattern === "*") return true;
  if (!pattern.includes("*")) return pattern === value;
  const re = new RegExp("^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(value);
}

/** True when the value is fully contained in the proposal (exact, pattern or interval containment). */
export function proposalCovers(p: AuthValue, v: AuthValue): boolean {
  if (p.high === "" && v.high === "") return patternMatches(p.low, v.low);
  if (p.high !== "") {
    // proposal interval [p.low, p.high]
    const lowOk = v.low >= p.low && v.low <= p.high;
    const highOk = v.high === "" || (v.high >= p.low && v.high <= p.high);
    return lowOk && highOk && !v.low.includes("*") && !v.high.includes("*");
  }
  // proposal single value, value is an interval: only covered when the interval is that single value
  return v.low === p.low && v.high === p.low;
}

// ---------------------------------------------------------------------------
// Step 2 + support: candidate roles and relevance
// ---------------------------------------------------------------------------

export interface RoleMatchInput {
  role: string;
  matchedTcodes: string[];
  roleTcodeCount: number;
}

export function rankCandidateRoles(
  matches: RoleMatchInput[],
  inputCount: number,
  scope: ScopeEntry[],
  hist: HistoricalValueRow[],
  rolesWithAgr1251: Set<string> | null,
  config: AppConfig,
): CandidateRole[] {
  const w = config.weights.relevance;
  const maxMatch = Math.max(1, ...matches.map((m) => m.matchedTcodes.length));
  const keysByRole = new Map<string, Set<string>>();
  for (const h of hist) {
    const k = `${h.object}|${h.field}`;
    let s = keysByRole.get(h.role);
    if (!s) keysByRole.set(h.role, (s = new Set()));
    s.add(k);
  }
  const roles = matches.map((m) => {
    const matched = new Set(m.matchedTcodes);
    const applicable = scope.filter((e) => e.tcodes.some((t) => matched.has(t)));
    const withRecords = keysByRole.get(m.role);
    const support = applicable.length === 0 || !withRecords ? 0 : applicable.filter((e) => withRecords.has(`${e.object}|${e.field}`)).length / applicable.length;
    const coverage = inputCount ? m.matchedTcodes.length / inputCount : 0;
    const countNorm = m.matchedTcodes.length / maxMatch;
    const relevance = 100 * (w.coverage * coverage + w.count * countNorm + w.support * support);
    return {
      role: m.role,
      matchedTcodes: [...m.matchedTcodes].sort(),
      matchCount: m.matchedTcodes.length,
      matchPct: round1(coverage * 100),
      roleTcodeCount: m.roleTcodeCount,
      historicalSupport: round3(support),
      relevance: round1(relevance),
      inAgr1251: rolesWithAgr1251 ? rolesWithAgr1251.has(m.role) : false,
    } satisfies CandidateRole;
  });
  return roles.sort((a, b) => b.relevance - a.relevance || b.matchCount - a.matchCount || a.role.localeCompare(b.role));
}

// ---------------------------------------------------------------------------
// Steps 4–5: evidence aggregation, deterministic confidence, risk flags
// ---------------------------------------------------------------------------

export function confidenceLabel(score: number, config: AppConfig): ConfidenceLabel {
  if (score >= config.thresholds.highMin) return "High";
  if (score >= config.thresholds.mediumMin) return "Medium";
  return "Low";
}

export function valueFlags(object: string, field: string, v: AuthValue, config: AppConfig): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (isFullWildcard(v)) flags.push("WILDCARD");
  else if (isPatternWildcard(v)) flags.push("PATTERN_WILDCARD");
  if (isBroadRange(v)) flags.push("BROAD_RANGE");
  else if (v.high !== "") flags.push("RANGE");
  if (isBlank(v)) flags.push("BLANK");
  if (isOrgPlaceholder(v)) flags.push("ORG_LEVEL");
  if (
    config.risk.sensitiveObjects.includes(object) ||
    (field === "ACTVT" && (config.risk.sensitiveActvt.includes(v.low) || (v.high !== "" && config.risk.sensitiveActvt.some((a) => a >= v.low && a <= v.high))))
  ) {
    flags.push("SENSITIVE");
  }
  return flags;
}

export function evidenceScore(
  parts: { roleCoverage: number; consistency: number; tcodeCoverage: number; records: number; roleCount: number },
  config: AppConfig,
): { score: number; capped: boolean } {
  const w = config.weights.evidence;
  const sat = config.thresholds.volumeSaturation;
  const volume = Math.min(1, Math.log(1 + parts.records) / Math.log(1 + sat));
  let score = 100 * (w.roleCoverage * parts.roleCoverage + w.consistency * parts.consistency + w.tcodeCoverage * parts.tcodeCoverage + w.volume * volume);
  let capped = false;
  if (parts.roleCount < config.thresholds.minSupportingRoles && score > config.thresholds.lowEvidenceCap) {
    score = config.thresholds.lowEvidenceCap;
    capped = true;
  }
  return { score: round1(score), capped };
}

export function buildRecommendations(
  scope: ScopeEntry[],
  candidates: CandidateRole[],
  hist: HistoricalValueRow[],
  config: AppConfig,
): Recommendation[] {
  const matchedByRole = new Map(candidates.map((c) => [c.role, new Set(c.matchedTcodes)]));
  const histByKey = new Map<string, HistoricalValueRow[]>();
  for (const h of hist) {
    const k = `${h.object}|${h.field}`;
    let arr = histByKey.get(k);
    if (!arr) histByKey.set(k, (arr = []));
    arr.push(h);
  }

  return scope.map((entry) => {
    const key = `${entry.object}|${entry.field}`;
    const entryTcodes = new Set(entry.tcodes);
    const eligible = new Set(
      candidates.filter((c) => c.matchedTcodes.some((t) => entryTcodes.has(t))).map((c) => c.role),
    );

    // Group eligible historical rows by value
    const byValue = new Map<string, { low: string; high: string; roles: Set<string>; records: number }>();
    const relevantRoles = new Set<string>();
    for (const h of histByKey.get(key) ?? []) {
      if (!eligible.has(h.role)) continue;
      relevantRoles.add(h.role);
      const vk = valueKey(h);
      let g = byValue.get(vk);
      if (!g) byValue.set(vk, (g = { low: h.low, high: h.high, roles: new Set(), records: 0 }));
      g.roles.add(h.role);
      g.records += h.records;
    }

    // Per input transaction: its USOBT_C proposals and the relevant roles that contain it.
    const perTcode = entry.tcodes.map((t) => {
      const proposals = entry.proposals.filter((p) => p.tcodes.includes(t));
      const constraining = proposals.filter(isConstrainingProposal);
      const constrained = constraining.length > 0 && constraining.length === proposals.length;
      const roles = new Set([...relevantRoles].filter((r) => matchedByRole.get(r)?.has(t)));
      return { tcode: t, constrained, constraining, roles };
    });

    let values: ValueEvidence[] = [...byValue.values()].map((g) => {
      const roles = [...g.roles].sort();
      // Transactions for which this value is within the SU24 proposal (or unconstrained).
      const applicable = perTcode.filter((p) => !p.constrained || p.constraining.some((cp) => proposalCovers(cp, g)));
      const inProposal = applicable.length > 0;
      const measured = inProposal ? applicable : perTcode;
      // Consistency: share of roles containing transaction T that hold this value; best supporting T.
      let consistency = 0;
      const tcodes: string[] = [];
      for (const p of measured) {
        if (p.roles.size === 0) continue;
        const hit = roles.filter((r) => p.roles.has(r)).length;
        if (hit > 0) tcodes.push(p.tcode);
        consistency = Math.max(consistency, hit / p.roles.size);
      }
      const roleCoverage = eligible.size ? roles.length / eligible.size : 0;
      const tcodeCoverage = measured.length ? tcodes.length / measured.length : 0;
      const { score, capped } = evidenceScore(
        { roleCoverage, consistency, tcodeCoverage, records: g.records, roleCount: roles.length },
        config,
      );
      const flags = valueFlags(entry.object, entry.field, g, config);
      if (!inProposal) flags.push("EXCEEDS_SU24_PROPOSAL");
      if (roles.length < config.thresholds.minSupportingRoles) flags.push("INSUFFICIENT_EVIDENCE");
      return {
        low: g.low,
        high: g.high,
        display: displayValue(g),
        records: g.records,
        roles,
        roleCount: roles.length,
        roleCoveragePct: round1(roleCoverage * 100),
        consistencyPct: round1(consistency * 100),
        tcodes,
        tcodeCoveragePct: round1(tcodeCoverage * 100),
        inProposal,
        evidenceScore: score,
        confidence: confidenceLabel(score, config),
        capped,
        flags,
      };
    });

    values.sort((a, b) => Number(b.inProposal) - Number(a.inProposal) || b.evidenceScore - a.evidenceScore || a.display.localeCompare(b.display));
    const totalValues = values.length;
    const deterministic = decide(entry, values, relevantRoles.size, eligible.size, config);
    // keep every suggested value even when truncating the evidence list
    const keep = new Set(deterministic.suggested.map(valueKey));
    const limit = config.thresholds.maxValuesPerField;
    if (values.length > limit) {
      values = values.filter((v, i) => i < limit || keep.has(valueKey(v)));
    }

    return {
      key,
      object: entry.object,
      field: entry.field,
      tcodes: entry.tcodes,
      proposals: entry.proposals,
      eligibleRoleCount: eligible.size,
      relevantRoleCount: relevantRoles.size,
      values,
      truncatedValueCount: totalValues - values.length,
      deterministic,
      llm: null,
    } satisfies Recommendation;
  });
}

function decide(
  entry: ScopeEntry,
  values: ValueEvidence[],
  relevantRoles: number,
  eligibleRoles: number,
  config: AppConfig,
): DeterministicSuggestion {
  const t = config.thresholds;

  // S_TCODE/TCD: the start authorization for the requested transactions is required by definition.
  if (entry.object === "S_TCODE" && entry.field === "TCD") {
    const suggested = dedupeValues(entry.proposals.filter((p) => !isBlank(p)));
    return {
      type: "usobt_proposal",
      suggested,
      evidenceScore: 100,
      confidence: "High",
      reason: "Start authorization for the requested transactions (S_TCODE is required for every transaction started from the menu).",
      flags: [],
      requiresAck: false,
    };
  }

  if (values.length === 0) {
    const concrete = dedupeValues(entry.proposals.filter((p) => !isBlank(p)));
    const flags: RiskFlag[] = ["NO_HISTORY"];
    if (concrete.some(isOrgPlaceholder)) flags.push("ORG_LEVEL");
    for (const v of concrete) for (const f of valueFlags(entry.object, entry.field, v, config)) if (!flags.includes(f)) flags.push(f);
    const why =
      eligibleRoles === 0
        ? "No historical role contains a transaction that requires this object-field."
        : "None of the matching historical roles has AGR_1251 values for this object-field.";
    if (concrete.length) {
      return {
        type: "usobt_proposal",
        suggested: concrete,
        evidenceScore: 0,
        confidence: "Low",
        reason: `${why} Showing the USOBT_C (SU24) proposal for ${entry.tcodes.join(", ")}. Manual review required.`,
        flags,
        requiresAck: concrete.some((v) => isFullWildcard(v) || isBroadRange(v)),
      };
    }
    return {
      type: "manual_review",
      suggested: [],
      evidenceScore: 0,
      confidence: "Low",
      reason: `${why} USOBT_C proposes this field without a value, so it must be maintained manually.`,
      flags: [...flags, "BLANK"],
      requiresAck: false,
    };
  }

  const eligibleForSuggestion = values.filter((v) => v.inProposal || !config.usobt.excludeBeyondProposal);
  const included = eligibleForSuggestion.filter((v) => v.consistencyPct / 100 >= t.inclusionConsistency);
  // Only values that could be suggested can conflict; out-of-proposal values are already flagged EXCEEDS_SU24_PROPOSAL.
  const minority = eligibleForSuggestion.filter((v) => {
    const c = v.consistencyPct / 100;
    return c >= t.conflictMinority && c < t.inclusionConsistency;
  });
  const conflict = relevantRoles >= 2 && (minority.length > 0 || (included.length === 0 && eligibleForSuggestion.length > 1));

  const flags = new Set<RiskFlag>();
  if (conflict) flags.add("CONFLICTING_HISTORY");
  for (const v of included) for (const f of v.flags) flags.add(f);
  const excludedBeyond = values.filter((v) => !v.inProposal && v.consistencyPct / 100 >= t.inclusionConsistency);
  if (excludedBeyond.length) flags.add("EXCEEDS_SU24_PROPOSAL");

  if (included.length === 0) {
    const leading = (eligibleForSuggestion.length ? eligibleForSuggestion : values).slice(0, 3);
    return {
      type: "manual_review",
      suggested: [],
      evidenceScore: Math.max(0, ...leading.map((v) => v.evidenceScore)),
      confidence: "Low",
      reason:
        `No value is used by at least ${Math.round(t.inclusionConsistency * 100)}% of the ${relevantRoles} relevant role(s)` +
        (excludedBeyond.length ? " within the USOBT_C proposal" : "") +
        `. Leading options: ${leading.map((v) => `${v.display} (${v.consistencyPct}%)`).join(", ")}.`,
      flags: [...flags],
      requiresAck: false,
    };
  }

  let score = Math.min(...included.map((v) => v.evidenceScore));
  if (conflict) score = Math.min(score, t.highMin - 1);
  const requiresAck = included.some((v) => v.flags.some((f) => ACK_REQUIRED_FLAGS.includes(f)));
  const type = conflict || requiresAck ? "manual_review" : "historical_consensus";
  const parts = [
    `${included.map((v) => `${v.display} (${v.consistencyPct}% of roles with ${v.tcodes.join("/") || "the transactions"}, ${v.roleCount} roles)`).join(", ")} used consistently by the relevant historical roles`,
  ];
  if (conflict) parts.push(`conflicting minority values: ${minority.map((v) => `${v.display} (${v.consistencyPct}%)`).join(", ")}`);
  if (excludedBeyond.length) parts.push(`excluded beyond SU24 proposal: ${excludedBeyond.map((v) => v.display).join(", ")}`);
  if (requiresAck) parts.push("wildcard/broad range requires explicit acknowledgement");

  return {
    type,
    suggested: included.map((v) => ({ low: v.low, high: v.high })),
    evidenceScore: round1(score),
    confidence: confidenceLabel(score, config),
    reason: parts.join("; ") + ".",
    flags: [...flags],
    requiresAck,
  };
}

export function dedupeValues(values: AuthValue[]): AuthValue[] {
  const seen = new Set<string>();
  const out: AuthValue[] = [];
  for (const v of values) {
    const k = valueKey(v);
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ low: v.low, high: v.high });
    }
  }
  return out;
}

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round3 = (n: number) => Math.round(n * 1000) / 1000;
