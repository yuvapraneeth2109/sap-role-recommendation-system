import type { AnalysisResult, CandidateRole, Decision, HistoricalOnlyObject, Recommendation } from "@/lib/engine/types";

export interface LlmState {
  status: string;
  provider?: string;
  model?: string;
  promptVersion?: string;
  message?: string;
  notes?: string[];
  validationFailures?: string[];
  startedAt?: string;
  finishedAt?: string;
}

export interface Summary {
  id: string;
  title: string;
  status: "completed" | "failed" | "finalized";
  createdBy: string;
  createdAt: string;
  finalizedBy: string | null;
  finalizedAt: string | null;
  finalRoleName: string | null;
  datasetRefs: { id: string; kind: string; label: string; fileName: string; extractDate: string | null; rowCount: number }[];
  configVersion: number;
  algorithmVersion: string;
  durationMs: number;
  llm: LlmState;
  llmCalls: { batch: number; attempt: number; provider: string; model: string; prompt_version: string; status: string; validation_errors: string[]; latency_ms: number; created_at: string }[];
  summary: Omit<AnalysisResult, "candidateRoles" | "recommendations">;
  counts: { candidateRoles: number; recommendations: number };
  decisions: Record<string, Decision>;
}

export interface RecsPayload {
  recommendations: Recommendation[];
  historicalOnly: HistoricalOnlyObject[];
  decisions: Record<string, Decision>;
}

export interface RolesPayload {
  candidateRoles: CandidateRole[];
  tcodeStatus: AnalysisResult["tcodeStatus"];
  rolesMissingInAgr1251: string[];
}
