import type { AppConfig } from "./config.ts";
import type { CandidateRole, NameValidation, Recommendation, RoleNameSuggestion } from "./types.ts";

// Role-name recommendation (spec §6). Mandatory naming rules always take precedence over the LLM.
// SAP hard limits: AGR_NAME is 30 characters; SAP_* is reserved for SAP-delivered roles.

export const SAP_ROLE_NAME_MAX = 30;

const SAP_MODULES = [
  "FI", "CO", "MM", "SD", "PP", "PM", "QM", "WM", "EWM", "HR", "HCM", "PS", "BC", "BW", "CS", "LE",
  "TR", "IM", "RE", "FICO", "SRM", "CRM", "GRC", "BASIS", "PY", "PA", "OM",
];

const TCODE_MODULE_HINTS: [RegExp, string][] = [
  [/^(FB|F-|FS|FK|FD|FBL|FAGL|F\d|FV|FN|FT|OB)/, "FI"],
  [/^(KS|KO|KB|KE|KP|CJ|KA|S_ALR_8701)/, "CO"],
  [/^(ME|MI|MB|MM|MIR|MIGO|MD|MC|MK)/, "MM"],
  [/^(VA|VL|VF|VD|VK|VT|VB|VS)/, "SD"],
  [/^(CO|CR|CS|C2|MF|MD)/, "PP"],
  [/^(IW|IE|IL|IP|IK)/, "PM"],
  [/^(QA|QE|QM|QS|QP)/, "QM"],
  [/^(LT|LS|LX|LI|LB|LM)/, "WM"],
  [/^(PA|PE|PT|PP|PU|PC)/, "HR"],
  [/^(SU|SM|ST|SE|SA|SP|RZ|SC|SCC|STMS|SPRO|SQ)/, "BC"],
];

const DISPLAY_ACTVT = new Set(["03", "08", "09", "F4"]);

// Words that describe access level or are generic — never a meaningful "process" segment.
const NON_PROCESS_TOKENS = new Set([
  "DISPLAY", "DISP", "DSP", "MNT", "MAINT", "MAINTAIN", "CHANGE", "CHG", "CREATE", "CRT", "EDIT", "VIEW", "READ", "WRITE",
  "ALL", "FULL", "ADMIN", "ADM", "USER", "USERS", "ROLE", "ROLES", "GENERAL", "BASIC", "BASE", "COMMON", "STANDARD", "STD",
  "SUPER", "SUPERUSER", "ENDUSER", "AUTHS", "AUTH", "NEW", "OLD", "TEST", "COPY",
]);

export function validateRoleName(
  name: string,
  config: AppConfig,
  existingRoles: Set<string> | null,
): NameValidation {
  const n = config.naming;
  const issues: string[] = [];
  const trimmed = name.trim();
  if (!trimmed) issues.push("Name is empty");
  const max = Math.min(n.maxLength, SAP_ROLE_NAME_MAX);
  if (trimmed.length > max) issues.push(`Longer than ${max} characters (${trimmed.length})`);
  if (trimmed !== trimmed.toUpperCase()) issues.push("Must be upper case");
  let re: RegExp | null = null;
  try {
    re = new RegExp(n.regex);
  } catch {
    issues.push("Configured naming regex is invalid");
  }
  if (re && !re.test(trimmed)) issues.push(`Does not match the naming pattern ${n.regex}`);
  for (const r of n.reservedPrefixes) if (r && trimmed.startsWith(r)) issues.push(`Uses reserved prefix ${r}`);
  if (n.allowedPrefixes.length && !n.allowedPrefixes.some((p) => trimmed.startsWith(p)))
    issues.push(`Must start with one of: ${n.allowedPrefixes.join(", ")}`);
  if (existingRoles?.has(trimmed)) issues.push("A role with this name already exists in the AGR_TCODES snapshot");

  if (n.configured && n.segments.length && n.separator) {
    const parts = trimmed.split(n.separator);
    const required = n.segments.filter((s) => s.required).length;
    if (parts.length < required) issues.push(`Expected at least ${required} segments separated by "${n.separator}"`);
    if (parts.length > n.segments.length) issues.push(`Expected at most ${n.segments.length} segments`);
    n.segments.forEach((seg, i) => {
      const part = parts[i];
      if (part === undefined) return;
      if (part.length > seg.maxLength) issues.push(`Segment ${seg.name} "${part}" longer than ${seg.maxLength}`);
      if (seg.allowedValues.length && !seg.allowedValues.includes(part))
        issues.push(`Segment ${seg.name} must be one of ${seg.allowedValues.join(", ")}`);
    });
  }
  return { compliant: n.configured && issues.length === 0, provisional: !n.configured, issues };
}

function tokens(role: string): { prefix: string; body: string[] } {
  const colon = role.indexOf(":");
  if (colon > 0 && colon <= 5) return { prefix: role.slice(0, colon + 1), body: role.slice(colon + 1).split(/_+/).filter(Boolean) };
  const parts = role.split(/_+/).filter(Boolean);
  return { prefix: parts.length > 1 ? parts[0] + "_" : "", body: parts.length > 1 ? parts.slice(1) : parts };
}

function mode<T>(items: T[]): { value: T; count: number } | null {
  const m = new Map<T, number>();
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
  let best: { value: T; count: number } | null = null;
  for (const [value, count] of m) if (!best || count > best.count) best = { value, count };
  return best;
}

export interface NamingContext {
  module: string;
  process: string;
  access: string;
}

export function inferNamingContext(candidates: CandidateRole[], tcodes: string[], recs: Recommendation[]): NamingContext {
  const top = candidates.slice(0, 15);
  const allTokens = top.flatMap((c) => tokens(c.role).body);
  const moduleFromRoles = mode(allTokens.filter((t) => SAP_MODULES.includes(t)));
  let module = moduleFromRoles?.value ?? "";
  if (!module) {
    const hints = tcodes.map((t) => TCODE_MODULE_HINTS.find(([re]) => re.test(t))?.[1]).filter((x): x is string => !!x);
    module = mode(hints)?.value ?? "GEN";
  }
  const processTok = mode(allTokens.filter((t) => /^[A-Z]{2,12}$/.test(t) && !SAP_MODULES.includes(t) && !NON_PROCESS_TOKENS.has(t)));
  const process = processTok && processTok.count >= 2 ? processTok.value : (tcodes[0] ?? "ROLE").replace(/[^A-Z0-9]/g, "");
  const actvt = recs
    .filter((r) => r.field === "ACTVT")
    .flatMap((r) => r.deterministic.suggested.map((v) => v.low));
  const access = actvt.length === 0 ? "" : actvt.every((a) => DISPLAY_ACTVT.has(a)) ? "DSP" : "MNT";
  return { module, process, access };
}

function sanitize(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9_:/]/g, "");
}

function uniqueWithSequence(base: string, max: number, existing: Set<string> | null, sep: string): string {
  if (!existing?.has(base) && base.length <= max) return base;
  for (let i = 1; i < 100; i++) {
    const suffix = sep + String(i).padStart(2, "0");
    const candidate = base.slice(0, max - suffix.length) + suffix;
    if (!existing?.has(candidate)) return candidate;
  }
  return base.slice(0, max);
}

export function ruleBasedName(ctx: NamingContext, config: AppConfig, existing: Set<string> | null): RoleNameSuggestion {
  const n = config.naming;
  const max = Math.min(n.maxLength, SAP_ROLE_NAME_MAX);
  const values: Record<string, string> = { MODULE: ctx.module, PROCESS: ctx.process, ACCESS: ctx.access };
  const parts: string[] = [];
  for (const seg of n.segments) {
    if (seg.name === "SEQ") continue;
    let v = sanitize(values[seg.name] || seg.defaultValue || "");
    if (seg.allowedValues.length && !seg.allowedValues.includes(v)) v = seg.defaultValue && seg.allowedValues.includes(seg.defaultValue) ? seg.defaultValue : v;
    v = v.slice(0, seg.maxLength);
    if (v) parts.push(v);
  }
  const name = uniqueWithSequence(parts.join(n.separator || "_"), max, existing, n.separator || "_");
  return {
    source: "rule",
    name,
    explanation: `Built from the ${n.configured ? "configured" : "default (unconfigured)"} segment template ${n.segments.map((s) => s.name).join(n.separator || "_")}: module ${ctx.module || "—"}, process ${ctx.process || "—"}, access ${ctx.access || "—"}.`,
    validation: validateRoleName(name, config, existing),
  };
}

export function historicalPatternName(candidates: CandidateRole[], config: AppConfig, existing: Set<string> | null): RoleNameSuggestion | null {
  const top = candidates.slice(0, 15);
  if (top.length === 0) return null;
  const parsed = top.map((c) => tokens(c.role));
  const prefix = mode(parsed.map((p) => p.prefix));
  const body: string[] = [];
  for (let i = 0; i < 6; i++) {
    const m = mode(parsed.map((p) => p.body[i]).filter((x): x is string => !!x));
    if (!m || m.count / top.length < 0.5) break;
    body.push(m.value);
  }
  if (body.length === 0) return null;
  const sep = "_";
  const max = Math.min(config.naming.maxLength, SAP_ROLE_NAME_MAX);
  const base = sanitize((prefix?.value ?? "") + body.join(sep));
  const name = uniqueWithSequence(base, max, existing, sep);
  return {
    source: "historical",
    name,
    explanation: `Recurring structure of the ${top.length} most relevant historical roles: prefix "${prefix?.value || "none"}" (${prefix?.count ?? 0}/${top.length}), common tokens ${body.join(sep)}${name !== base ? "; sequence added for uniqueness" : ""}.`,
    validation: validateRoleName(name, config, existing),
  };
}
