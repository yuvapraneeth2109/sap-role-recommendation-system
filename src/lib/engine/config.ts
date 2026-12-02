import { z } from "zod";

// Business configuration. Every analysis stores a snapshot of the config it ran with,
// so results are reproducible for the same dataset snapshot + config + model version.

const weight = z.number().min(0).max(1);

export const NamingSegmentSchema = z.object({
  name: z.string().min(1).max(20), // e.g. PREFIX, SYSTEM, MODULE, PROCESS, ACCESS, REGION, SEQ
  required: z.boolean().default(true),
  allowedValues: z.array(z.string().max(30)).default([]), // empty = free text
  defaultValue: z.string().max(30).default(""),
  maxLength: z.number().int().min(1).max(30).default(10),
});

export const ConfigSchema = z.object({
  weights: z.object({
    relevance: z.object({ coverage: weight, count: weight, support: weight }),
    evidence: z.object({ roleCoverage: weight, consistency: weight, tcodeCoverage: weight, volume: weight }),
  }),
  thresholds: z.object({
    minSupportingRoles: z.number().int().min(1).max(100),
    lowEvidenceCap: z.number().min(0).max(100),
    highMin: z.number().min(0).max(100),
    mediumMin: z.number().min(0).max(100),
    inclusionConsistency: z.number().min(0).max(1),
    conflictMinority: z.number().min(0).max(1),
    volumeSaturation: z.number().int().min(1).max(100000),
    maxValuesPerField: z.number().int().min(5).max(500),
  }),
  usobt: z.object({
    includedTypes: z.array(z.string().min(1).max(4)).min(1),
    excludeBeyondProposal: z.boolean(),
  }),
  risk: z.object({
    sensitiveObjects: z.array(z.string().max(10)),
    sensitiveActvt: z.array(z.string().max(4)),
  }),
  naming: z.object({
    configured: z.boolean(),
    separator: z.string().max(2),
    maxLength: z.number().int().min(5).max(30),
    regex: z.string().max(300),
    allowedPrefixes: z.array(z.string().max(10)),
    reservedPrefixes: z.array(z.string().max(10)),
    segments: z.array(NamingSegmentSchema).max(10),
    singleRoleIndicator: z.string().max(5),
    compositeRoleIndicator: z.string().max(5),
    examples: z.array(z.string().max(30)).max(20),
  }),
  data: z.object({
    freshnessDays: z.number().int().min(1).max(3650),
    purgeSupersededRows: z.boolean(),
  }),
  retention: z.object({
    analysisDays: z.number().int().min(1).max(3650),
    auditDays: z.number().int().min(30).max(3650),
  }),
  llm: z.object({
    enabled: z.boolean(),
    temperature: z.number().min(0).max(1),
    maxItemsPerCall: z.number().int().min(5).max(80),
    timeoutMs: z.number().int().min(5000).max(55000),
    roleIdentity: z.enum(["aliases", "names"]),
    sendHistoricalNamesForNaming: z.boolean(),
  }),
  sod: z.object({
    allowCombinedAdminAndApprover: z.boolean(),
  }),
});

export type AppConfig = z.infer<typeof ConfigSchema>;
export type NamingSegment = z.infer<typeof NamingSegmentSchema>;

export const DEFAULT_CONFIG: AppConfig = {
  weights: {
    relevance: { coverage: 0.6, count: 0.25, support: 0.15 },
    evidence: { roleCoverage: 0.4, consistency: 0.3, tcodeCoverage: 0.2, volume: 0.1 },
  },
  thresholds: {
    minSupportingRoles: 3,
    lowEvidenceCap: 60,
    highMin: 75,
    mediumMin: 50,
    inclusionConsistency: 0.5,
    conflictMinority: 0.2,
    volumeSaturation: 20,
    maxValuesPerField: 50,
  },
  usobt: {
    includedTypes: ["TR"],
    excludeBeyondProposal: true,
  },
  risk: {
    sensitiveObjects: [
      "S_DEVELOP", "S_TABU_DIS", "S_TABU_NAM", "S_TABU_CLI", "S_USER_GRP", "S_USER_AGR",
      "S_USER_PRO", "S_USER_AUT", "S_USER_SAS", "S_RFC", "S_RFCACL", "S_PROGRAM", "S_BTCH_ADM",
      "S_BTCH_NAM", "S_ADMI_FCD", "S_TRANSPRT", "S_CTS_ADMI", "S_DATASET", "S_LOG_COM",
      "S_RZL_ADM", "S_CLNT_IMP", "S_SPO_DEV", "S_C_FUNCT", "S_DBG", "S_QUERY",
    ],
    sensitiveActvt: ["06", "*"],
  },
  naming: {
    configured: false,
    separator: "_",
    maxLength: 30,
    regex: "^[A-Z0-9_:/]+$",
    allowedPrefixes: ["Z", "Y"],
    reservedPrefixes: ["SAP_", "SAP:"],
    segments: [
      { name: "PREFIX", required: true, allowedValues: [], defaultValue: "Z", maxLength: 3 },
      { name: "MODULE", required: true, allowedValues: [], defaultValue: "", maxLength: 4 },
      { name: "PROCESS", required: true, allowedValues: [], defaultValue: "", maxLength: 12 },
      { name: "ACCESS", required: true, allowedValues: ["DSP", "MNT"], defaultValue: "", maxLength: 3 },
      { name: "SEQ", required: false, allowedValues: [], defaultValue: "", maxLength: 3 },
    ],
    singleRoleIndicator: "",
    compositeRoleIndicator: "",
    examples: [],
  },
  data: {
    freshnessDays: 90,
    purgeSupersededRows: true,
  },
  retention: {
    analysisDays: 90,
    auditDays: 365,
  },
  llm: {
    enabled: true,
    temperature: 0.1,
    maxItemsPerCall: 40,
    timeoutMs: 45000,
    roleIdentity: "aliases",
    sendHistoricalNamesForNaming: true,
  },
  sod: {
    allowCombinedAdminAndApprover: false,
  },
};

/** Validates a config candidate; returns readable issues instead of throwing. */
export function validateConfig(candidate: unknown): { ok: true; config: AppConfig } | { ok: false; issues: string[] } {
  const parsed = ConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  const c = parsed.data;
  const issues: string[] = [];
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  if (Math.abs(sum(c.weights.relevance) - 1) > 0.001) issues.push("weights.relevance must add up to 1.0");
  if (Math.abs(sum(c.weights.evidence) - 1) > 0.001) issues.push("weights.evidence must add up to 1.0");
  if (c.thresholds.mediumMin >= c.thresholds.highMin) issues.push("thresholds.mediumMin must be lower than highMin");
  if (c.thresholds.conflictMinority >= c.thresholds.inclusionConsistency)
    issues.push("thresholds.conflictMinority must be lower than inclusionConsistency");
  try {
    new RegExp(c.naming.regex);
  } catch {
    issues.push("naming.regex is not a valid regular expression");
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, config: c };
}

/** Merges a stored (possibly older) config over defaults so new keys always exist. */
export function mergeWithDefaults(stored: unknown): AppConfig {
  if (!stored || typeof stored !== "object") return structuredClone(DEFAULT_CONFIG);
  const out = structuredClone(DEFAULT_CONFIG) as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
    if (k in out && v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = { ...(out[k] as object), ...(v as object) };
    }
  }
  const parsed = ConfigSchema.safeParse(out);
  return parsed.success ? parsed.data : structuredClone(DEFAULT_CONFIG);
}
