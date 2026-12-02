// Shared domain types for the SAP role recommendation engine.
// Pure types only — safe to import from client and server code.

export const ALGORITHM_VERSION = "1.0.0";
export const PROMPT_VERSION = "rr-prompt-1.0";
export const EXPORT_SCHEMA_VERSION = "sap-role-recommendation/1.0";

export type DatasetKind = "AGR_TCODES" | "USOBT_C" | "AGR_1251";
export const DATASET_KINDS: DatasetKind[] = ["AGR_TCODES", "USOBT_C", "AGR_1251"];

export type UserRole = "security_admin" | "app_admin" | "auditor";

export type RiskFlag =
  | "WILDCARD" // full '*' value
  | "PATTERN_WILDCARD" // partial pattern such as Z*
  | "BROAD_RANGE"
  | "RANGE"
  | "BLANK" // field maintained with an empty value (never converted to '*')
  | "ORG_LEVEL" // $-placeholder, maintained through organisational levels (AGR_1252)
  | "SENSITIVE"
  | "EXCEEDS_SU24_PROPOSAL" // historical value outside the USOBT_C proposal for the input transactions
  | "CONFLICTING_HISTORY"
  | "INSUFFICIENT_EVIDENCE"
  | "NO_HISTORY";

export const RISK_FLAG_LABELS: Record<RiskFlag, string> = {
  WILDCARD: "Full wildcard (*)",
  PATTERN_WILDCARD: "Pattern wildcard",
  BROAD_RANGE: "Broad range",
  RANGE: "Range (LOW–HIGH)",
  BLANK: "Blank value",
  ORG_LEVEL: "Org-level field",
  SENSITIVE: "Sensitive access",
  EXCEEDS_SU24_PROPOSAL: "Beyond SU24 proposal",
  CONFLICTING_HISTORY: "Conflicting history",
  INSUFFICIENT_EVIDENCE: "Insufficient evidence",
  NO_HISTORY: "No historical evidence",
};

/** Flags that need an explicit reviewer acknowledgement before acceptance. */
export const ACK_REQUIRED_FLAGS: RiskFlag[] = ["WILDCARD", "BROAD_RANGE"];

export type ConfidenceLabel = "High" | "Medium" | "Low";

export type RecommendationType =
  | "historical_consensus"
  | "usobt_proposal"
  | "alternative"
  | "manual_review";

export interface AuthValue {
  low: string;
  high: string;
}

export interface TcodeInputResult {
  valid: string[];
  rejected: { input: string; reason: string }[];
  duplicatesRemoved: number;
}

export interface CandidateRole {
  role: string;
  matchedTcodes: string[];
  matchCount: number;
  matchPct: number; // 0..100 of input transactions
  roleTcodeCount: number; // total transactions in the role
  historicalSupport: number; // 0..1 share of applicable object-fields with AGR_1251 records
  relevance: number; // 0..100
  inAgr1251: boolean;
}

export interface ProposalValue extends AuthValue {
  tcodes: string[];
}

export interface ScopeEntry {
  object: string;
  field: string;
  tcodes: string[]; // input transactions whose USOBT_C proposal contains this object-field
  proposals: ProposalValue[]; // distinct proposal values (may contain blank)
}

/** One aggregated AGR_1251 group: (object, field, low, high, role) with its record count. */
export interface HistoricalValueRow {
  object: string;
  field: string;
  low: string;
  high: string;
  role: string;
  records: number;
}

export interface UsobtRow {
  tcode: string;
  object: string;
  field: string;
  low: string;
  high: string;
}

export interface ValueEvidence extends AuthValue {
  display: string;
  records: number;
  roles: string[];
  roleCount: number;
  roleCoveragePct: number; // % of eligible candidate roles holding the value
  consistencyPct: number; // % of relevant roles (with any record for the object-field) using this value
  tcodes: string[]; // input transactions whose evidence supports the value
  tcodeCoveragePct: number;
  inProposal: boolean;
  evidenceScore: number; // 0..100 deterministic
  confidence: ConfidenceLabel;
  capped: boolean;
  flags: RiskFlag[];
}

export interface DeterministicSuggestion {
  type: RecommendationType;
  suggested: AuthValue[];
  evidenceScore: number;
  confidence: ConfidenceLabel;
  reason: string;
  flags: RiskFlag[];
  requiresAck: boolean;
}

export interface LlmSuggestion {
  type: RecommendationType;
  suggested: AuthValue[];
  reason: string;
  supportingRoles: string[];
  riskFlags: RiskFlag[];
  llmConfidenceLabel?: string; // what the model said — never used as the score
}

export interface Recommendation {
  key: string; // OBJECT|FIELD
  object: string;
  field: string;
  tcodes: string[];
  proposals: ProposalValue[];
  eligibleRoleCount: number; // candidate roles containing at least one tcode that needs this object-field
  relevantRoleCount: number; // eligible roles with AGR_1251 records for this object-field
  values: ValueEvidence[];
  truncatedValueCount: number;
  deterministic: DeterministicSuggestion;
  llm?: LlmSuggestion | null;
  llmRejected?: string[]; // validation failures for this item
}

export interface HistoricalOnlyObject {
  object: string;
  roleCount: number;
  records: number;
}

export interface NameValidation {
  compliant: boolean;
  provisional: boolean;
  issues: string[];
}

export interface RoleNameSuggestion {
  source: "rule" | "historical" | "llm";
  name: string;
  explanation: string;
  validation: NameValidation;
}

export interface AnalysisWarning {
  code: string;
  message: string;
  severity: "info" | "warning" | "error";
}

export interface AnalysisResult {
  algorithmVersion: string;
  input: TcodeInputResult;
  tcodeStatus: {
    tcode: string;
    rolesFound: number;
    inUsobt: boolean;
    objectFieldCount: number;
  }[];
  candidateRoles: CandidateRole[];
  scope: ScopeEntry[];
  recommendations: Recommendation[];
  historicalOnly: HistoricalOnlyObject[];
  rolesMissingInAgr1251: string[];
  roleNames: RoleNameSuggestion[];
  warnings: AnalysisWarning[];
  stats: {
    candidateRoleCount: number;
    objectFieldCount: number;
    historicalRecordCount: number;
    durationMs: number;
  };
}

export type DecisionAction = "accept" | "edit" | "reject";

export interface Decision {
  itemKey: string; // OBJECT|FIELD or ROLE_NAME
  action: DecisionAction;
  values: AuthValue[] | null;
  roleName?: string | null;
  comment: string;
  wildcardAcknowledged: boolean;
  reviewer: string;
  decidedAt: string;
}

export function valueKey(v: AuthValue): string {
  return `${v.low}\u0000${v.high}`;
}

export function displayValue(v: AuthValue): string {
  if (v.low === "" && v.high === "") return "(blank)";
  if (v.high) return `${v.low || "(blank)"} – ${v.high}`;
  return v.low;
}
