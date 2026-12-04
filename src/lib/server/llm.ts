import "server-only";
import { createHash } from "node:crypto";
import {
  batchRecommendations,
  buildRoleAliases,
  buildUserPayload,
  SYSTEM_PROMPT,
  validateLlmResponse,
  type PromptBatch,
} from "../engine/llm-contract";
import { validateRoleName } from "../engine/naming";
import { PROMPT_VERSION, type AnalysisResult, type RoleNameSuggestion } from "../engine/types";
import type { AppConfig } from "../engine/config";
import { db, HttpError } from "./db";
import { getLlmSettings, toEndpoint, type ProviderEndpoint } from "./llm-settings";
import { getAnalysis, existingRoleNameSet, type AnalysisRecord, type LlmState } from "./analysis";
import { audit } from "./audit";

// The AI step runs as many SHORT requests driven by the browser (start → batch 0..n-1 → finish),
// so no single serverless request has to wait for a long model answer. Each batch is small
// (BATCH_SIZE object-fields), validated on its own and persisted immediately; a failed batch
// never loses the others, and the deterministic analysis is never touched.

export const BATCH_SIZE = 8;
const CALL_TIMEOUT_MS = 25_000;
const STALE_RUN_MS = 90_000;

type Provider = ProviderEndpoint;

export async function llmProvider(): Promise<Provider | null> {
  return toEndpoint(await getLlmSettings());
}

export class ProviderUnavailable extends Error {}

export async function chat(p: Provider, system: string, user: string, temperature: number, timeoutMs: number): Promise<{ text: string; model: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(p.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...p.headers },
      body: JSON.stringify({
        model: p.model,
        temperature,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 300);
      throw new ProviderUnavailable(`LLM provider returned HTTP ${res.status}: ${detail}`);
    }
    const json = (await res.json()) as { model?: string; choices?: { message?: { content?: string } }[] };
    const text = json.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("Provider response has no message content");
    return { text, model: json.model || p.model };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error(`LLM request timed out after ${Math.round(timeoutMs / 1000)}s`);
    if (e instanceof ProviderUnavailable) throw e;
    if (e instanceof TypeError) throw new ProviderUnavailable(`LLM provider unreachable: ${e.message}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function namingRules(c: AppConfig): string {
  const n = c.naming;
  return [
    `max length ${n.maxLength}`,
    `pattern ${n.regex}`,
    n.allowedPrefixes.length ? `must start with ${n.allowedPrefixes.join(" or ")}` : "",
    n.reservedPrefixes.length ? `must not start with ${n.reservedPrefixes.join(", ")}` : "",
    n.configured ? `segments ${n.segments.map((s) => s.name + (s.allowedValues.length ? `(${s.allowedValues.join("/")})` : "")).join(n.separator)}` : "no organization template configured",
    n.examples.length ? `valid examples: ${n.examples.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

interface RunState extends LlmState {
  updatedAt?: string;
  batches?: number;
  done?: number;
  pendingNames?: { name: string; explanation: string }[];
}

function batchesFor(a: AnalysisRecord): PromptBatch[] {
  return batchRecommendations(a.result.recommendations, BATCH_SIZE);
}

async function saveState(id: string, mutate: (result: AnalysisResult, state: RunState) => void): Promise<RunState> {
  const sql = await db();
  return sql.begin(async (tx) => {
    const [row] = await tx`select result, llm from analyses where id = ${id} for update`;
    const result = row.result as AnalysisResult;
    const state = row.llm as RunState;
    mutate(result, state);
    state.updatedAt = new Date().toISOString();
    await tx`update analyses set result = ${tx.json(result as never)}, llm = ${tx.json(state as never)} where id = ${id}`;
    return state;
  });
}

/** Phase 1: claim the run, clear previous AI output, tell the browser how many batches to send. */
export async function startLlm(analysisId: string): Promise<{ state: LlmState; batches: number }> {
  const a = await getAnalysis(analysisId);
  if (a.status === "finalized") throw new HttpError(409, "Analysis is finalized; the AI step cannot be re-run.");
  if (!a.config_snapshot.llm.enabled) throw new HttpError(409, "The AI step is disabled in Configuration.");
  const provider = await llmProvider();
  const sql = await db();
  if (!provider) {
    const state: LlmState = {
      status: "unavailable",
      message: "No AI provider is configured. Add an API key under Configuration → AI provider. The deterministic evidence analysis remains fully available.",
      finishedAt: new Date().toISOString(),
    };
    await sql`update analyses set llm = ${sql.json(state as never)} where id = ${analysisId}`;
    return { state, batches: 0 };
  }
  const current = a.llm as RunState;
  const lastActivity = new Date(current.updatedAt ?? current.startedAt ?? 0).getTime();
  if (current.status === "running" && Date.now() - lastActivity < STALE_RUN_MS)
    throw new HttpError(409, "The AI step is already running for this analysis (another tab?). Try again in a minute.");

  const n = batchesFor(a).length;
  const state = await saveState(analysisId, (result, s) => {
    for (const r of result.recommendations) {
      r.llm = null;
      r.llmRejected = [];
    }
    for (const k of Object.keys(s)) delete (s as unknown as Record<string, unknown>)[k];
    Object.assign(s, {
      status: "running",
      provider: provider.name,
      model: provider.model,
      promptVersion: PROMPT_VERSION,
      startedAt: new Date().toISOString(),
      batches: n,
      done: 0,
      notes: [],
      validationFailures: [],
      pendingNames: [],
    } satisfies RunState);
  });
  return { state, batches: n };
}

/** Phase 2: one small batch — call, validate, retry once, persist. */
export async function runLlmBatch(analysisId: string, index: number): Promise<{ answered: number; failures: string[]; unavailable: string | null }> {
  const a = await getAnalysis(analysisId);
  const st = a.llm as RunState;
  if (st.status !== "running") throw new HttpError(409, "Start the AI step first.");
  const batches = batchesFor(a);
  const batch = batches[index];
  if (!batch) throw new HttpError(404, "No such batch");
  const provider = await llmProvider();
  if (!provider) throw new HttpError(409, "No AI provider configured");
  const config = a.config_snapshot;
  const result = a.result;
  const aliases = buildRoleAliases(result.candidateRoles.map((c) => c.role), config.llm.roleIdentity);
  const user = buildUserPayload(batch, {
    analysisId,
    createdAt: a.created_at,
    inputTcodes: result.input.valid,
    aliases,
    naming: {
      configured: config.naming.configured,
      rules: namingRules(config),
      historicalRoleNames: config.llm.sendHistoricalNamesForNaming ? result.candidateRoles.slice(0, 20).map((c) => c.role) : [],
      ruleBased: result.roleNames.filter((n) => n.source !== "llm").map((n) => n.name),
    },
  });
  const sha = createHash("sha256").update(SYSTEM_PROMPT + user).digest("hex");
  const sql = await db();

  const failures: string[] = [];
  let unavailable: string | null = null;
  let accepted: ReturnType<typeof validateLlmResponse> | null = null;
  let modelUsed = provider.model;

  for (let attempt = 1; attempt <= 2 && !accepted && !unavailable; attempt++) {
    const t0 = Date.now();
    let text = "";
    let status = "ok";
    let errors: string[] = [];
    try {
      const res = await chat(provider, SYSTEM_PROMPT, user, config.llm.temperature, CALL_TIMEOUT_MS);
      text = res.text;
      modelUsed = res.model;
      const v = validateLlmResponse(text, batch, aliases);
      if (v.batchError) {
        status = "rejected";
        errors = [v.batchError];
      } else {
        accepted = v;
        errors = [...v.itemErrors].flatMap(([key, errs]) => errs.map((e) => `${key.replace("|", "/")}: ${e}`));
        status = errors.length ? "partial" : "ok";
      }
    } catch (e) {
      status = e instanceof ProviderUnavailable ? "unavailable" : "error";
      errors = [(e as Error).message];
      if (e instanceof ProviderUnavailable) unavailable = (e as Error).message;
    }
    await sql`
      insert into llm_calls (analysis_id, batch, attempt, provider, model, prompt_version, prompt_sha256, prompt_chars, status, response, validation_errors, latency_ms)
      values (${analysisId}, ${index + 1}, ${attempt}, ${provider.name}, ${modelUsed}, ${PROMPT_VERSION}, ${sha}, ${user.length + SYSTEM_PROMPT.length},
              ${status}, ${text.slice(0, 100_000)}, ${sql.json(errors as never)}, ${Date.now() - t0})`;
    if (!accepted) failures.push(`Batch ${index + 1} attempt ${attempt}: ${errors.join("; ")}`);
    else failures.push(...errors);
  }

  let answered = 0;
  await saveState(analysisId, (res, s) => {
    if (accepted) {
      for (const r of res.recommendations) {
        const sug = accepted.suggestions.get(r.key);
        if (sug) {
          r.llm = sug;
          answered++;
        }
        const errs = accepted.itemErrors.get(r.key);
        if (errs) r.llmRejected = errs;
      }
      s.notes = [...(s.notes ?? []), ...accepted.notes].slice(0, 300);
      if (batch.includeNames) s.pendingNames = accepted.names;
    }
    s.validationFailures = [...(s.validationFailures ?? []), ...failures].slice(0, 300);
    s.done = (s.done ?? 0) + 1;
    if (unavailable) s.message = unavailable;
    s.model = modelUsed;
  });
  return { answered, failures, unavailable };
}

/** Phase 3: AI role names (validated like any other name), final status, audit. */
export async function finishLlm(analysisId: string, actor: string, clientFailures: string[]): Promise<LlmState> {
  const a = await getAnalysis(analysisId);
  const config = a.config_snapshot;
  const existing = await existingRoleNameSet();
  const askable = batchesFor(a).reduce((n, b) => n + b.items.length, 0);
  let summary = { answered: 0, failures: 0 };
  const state = await saveState(analysisId, (result, s) => {
    const names: RoleNameSuggestion[] = [
      ...result.roleNames.filter((n) => n.source !== "llm"),
      ...(s.pendingNames ?? []).slice(0, 3).map((n) => ({ source: "llm" as const, name: n.name, explanation: n.explanation, validation: validateRoleName(n.name, config, existing) })),
    ];
    result.roleNames = names;
    const answered = result.recommendations.filter((r) => r.llm).length;
    const failures = [...(s.validationFailures ?? []), ...clientFailures];
    s.validationFailures = failures.slice(0, 300);
    const unavailable = s.message && /unreachable|HTTP (401|403|429|5\d\d)/.test(s.message) ? s.message : null;
    const aiNames = names.filter((n) => n.source === "llm").length;
    if (askable === 0) {
      // Nothing to explain (e.g. the transactions have no USOBT_C mapping): only role names were asked for.
      s.status = unavailable ? "unavailable" : failures.length && aiNames === 0 ? "failed" : "completed";
      s.message = unavailable
        ? `${unavailable}. Deterministic evidence remains available; retry later.`
        : `No authorization object-fields to explain (the transactions have no USOBT_C mapping). ${aiNames} AI role-name suggestion(s) generated.`;
    } else {
      s.status = answered === 0 ? (unavailable ? "unavailable" : "failed") : answered === askable && failures.length === 0 ? "completed" : "partial";
      s.message =
        answered === 0 && unavailable
          ? `${unavailable}. Deterministic evidence remains available; retry later.`
          : `${answered} of ${askable} object-fields received a validated AI suggestion.`;
    }
    s.finishedAt = new Date().toISOString();
    delete s.pendingNames;
    summary = { answered, failures: failures.length };
  });
  await audit(actor, "analysis.llm", "analysis", analysisId, {
    status: state.status,
    provider: state.provider,
    model: state.model,
    promptVersion: PROMPT_VERSION,
    answered: summary.answered,
    askable,
    validationFailures: summary.failures,
  });
  return state;
}
