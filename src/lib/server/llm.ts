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
import { PROMPT_VERSION, type RoleNameSuggestion } from "../engine/types";
import type { AppConfig } from "../engine/config";
import { db, HttpError } from "./db";
import { getAnalysis, existingRoleNameSet, type LlmState } from "./analysis";
import { audit } from "./audit";

const DEADLINE_MS = 55_000;
const MAX_PARALLEL = 3;

interface Provider {
  name: string;
  url: string;
  headers: Record<string, string>;
  model: string;
}

export function llmProvider(): Provider | null {
  const name = (process.env.LLM_PROVIDER || "").toLowerCase();
  const key = process.env.LLM_API_KEY || "";
  const model = process.env.LLM_MODEL || "";
  if (!name || !key || !model) return null;
  const base = (process.env.LLM_BASE_URL || "").replace(/\/+$/, "");
  switch (name) {
    case "azure": {
      if (!base) return null;
      const v = process.env.AZURE_OPENAI_API_VERSION || "2024-10-21";
      return { name, model, url: `${base}/chat/completions?api-version=${encodeURIComponent(v)}`, headers: { "api-key": key } };
    }
    case "openai":
      return { name, model, url: `${base || "https://api.openai.com/v1"}/chat/completions`, headers: { Authorization: `Bearer ${key}` } };
    case "groq":
      return { name, model, url: `${base || "https://api.groq.com/openai/v1"}/chat/completions`, headers: { Authorization: `Bearer ${key}` } };
    case "openrouter":
      return { name, model, url: `${base || "https://openrouter.ai/api/v1"}/chat/completions`, headers: { Authorization: `Bearer ${key}` } };
    default:
      return base ? { name, model, url: `${base}/chat/completions`, headers: { Authorization: `Bearer ${key}` } } : null;
  }
}

class ProviderUnavailable extends Error {}

async function chat(p: Provider, system: string, user: string, temperature: number, timeoutMs: number): Promise<{ text: string; model: string }> {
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
    if ((e as Error).name === "AbortError") throw new ProviderUnavailable(`LLM request timed out after ${Math.round(timeoutMs / 1000)}s`);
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

export async function runLlmStep(analysisId: string, actor: string): Promise<LlmState> {
  const a = await getAnalysis(analysisId);
  if (a.status === "finalized") throw new HttpError(409, "Analysis is finalized; the AI step cannot be re-run.");
  const config = a.config_snapshot;
  if (!config.llm.enabled) throw new HttpError(409, "The LLM step is disabled in Configuration.");
  const provider = llmProvider();
  const sql = await db();

  if (!provider) {
    const state: LlmState = {
      status: "unavailable",
      message: "No LLM provider is configured (LLM_PROVIDER, LLM_API_KEY, LLM_MODEL). The deterministic evidence analysis remains fully available.",
      finishedAt: new Date().toISOString(),
    };
    await sql`update analyses set llm = ${sql.json(state as never)} where id = ${analysisId}`;
    return state;
  }

  // claim the run (prevents double execution; stale runs older than 2 minutes can be retried)
  const claim = await sql`
    update analyses set llm = ${sql.json({ status: "running", startedAt: new Date().toISOString(), provider: provider.name, model: provider.model } as never)}
    where id = ${analysisId} and (llm->>'status' <> 'running' or (llm->>'startedAt')::timestamptz < now() - interval '2 minutes')
    returning id`;
  if (claim.length === 0) throw new HttpError(409, "The AI step is already running for this analysis.");

  const started = Date.now();
  const result = a.result;
  const aliases = buildRoleAliases(result.candidateRoles.map((c) => c.role), config.llm.roleIdentity);
  const batches = batchRecommendations(result.recommendations, config.llm.maxItemsPerCall);
  const ruleNames = result.roleNames.filter((n) => n.source !== "llm");
  const namingCtx = {
    configured: config.naming.configured,
    rules: namingRules(config),
    historicalRoleNames: config.llm.sendHistoricalNamesForNaming ? result.candidateRoles.slice(0, 20).map((c) => c.role) : [],
    ruleBased: ruleNames.map((n) => n.name),
  };

  const notes: string[] = [];
  const failures: string[] = [];
  let unavailable: string | null = null;
  let modelUsed = provider.model;
  const llmNames: { name: string; explanation: string }[] = [];
  const recByKey = new Map(result.recommendations.map((r) => [r.key, r]));
  for (const r of result.recommendations) {
    r.llm = null;
    r.llmRejected = [];
  }

  const runBatch = async (batch: PromptBatch, index: number) => {
    const user = buildUserPayload(batch, {
      analysisId,
      createdAt: a.created_at,
      inputTcodes: result.input.valid,
      aliases,
      naming: namingCtx,
    });
    const sha = createHash("sha256").update(SYSTEM_PROMPT + user).digest("hex");
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (unavailable) return;
      const remaining = DEADLINE_MS - (Date.now() - started);
      if (remaining < 4000) {
        failures.push(`Batch ${index + 1}: skipped, time budget exhausted`);
        return;
      }
      const t0 = Date.now();
      let text = "";
      let status = "ok";
      let errors: string[] = [];
      try {
        const res = await chat(provider, SYSTEM_PROMPT, user, config.llm.temperature, Math.min(config.llm.timeoutMs, remaining - 2000));
        text = res.text;
        modelUsed = res.model;
        const v = validateLlmResponse(text, batch, aliases);
        if (v.batchError) {
          status = "rejected";
          errors = [v.batchError];
        } else {
          for (const [key, s] of v.suggestions) {
            const rec = recByKey.get(key);
            if (rec) rec.llm = s;
          }
          for (const [key, errs] of v.itemErrors) {
            const rec = recByKey.get(key);
            if (rec) rec.llmRejected = errs;
            errors.push(...errs.map((e) => `${key.replace("|", "/")}: ${e}`));
          }
          notes.push(...v.notes);
          if (batch.includeNames) llmNames.push(...v.names);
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
      if (status === "ok" || status === "partial") {
        if (errors.length) failures.push(...errors);
        return;
      }
      if (status === "unavailable") return;
      failures.push(`Batch ${index + 1} attempt ${attempt}: ${errors.join("; ")}`);
      // one controlled retry for malformed / rejected output, then fail safe
    }
  };

  const queue = batches.map((b, i) => [b, i] as const);
  await Promise.all(
    Array.from({ length: Math.min(MAX_PARALLEL, queue.length) }, async () => {
      while (queue.length) {
        const [b, i] = queue.shift()!;
        await runBatch(b, i);
      }
    }),
  );

  // LLM role names: validated against the same rules; noncompliant names stay visible but flagged
  const existing = await existingRoleNameSet();
  const names: RoleNameSuggestion[] = [
    ...ruleNames,
    ...llmNames.slice(0, 3).map((n) => ({
      source: "llm" as const,
      name: n.name,
      explanation: n.explanation,
      validation: validateRoleName(n.name, config, existing),
    })),
  ];
  result.roleNames = names;

  const answered = result.recommendations.filter((r) => r.llm).length;
  const askable = batches.reduce((s, b) => s + b.items.length, 0);
  const state: LlmState = {
    status: unavailable && answered === 0 ? "unavailable" : answered === askable && failures.length === 0 ? "completed" : answered > 0 ? "partial" : "failed",
    provider: provider.name,
    model: modelUsed,
    promptVersion: PROMPT_VERSION,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
    message: unavailable
      ? `${unavailable}. Deterministic evidence remains available; retry later.`
      : `${answered} of ${askable} object-fields received a validated AI suggestion.`,
    notes: notes.slice(0, 200),
    validationFailures: failures.slice(0, 200),
  };
  await sql`update analyses set result = ${sql.json(result as never)}, llm = ${sql.json(state as never)} where id = ${analysisId}`;
  await audit(actor, "analysis.llm", "analysis", analysisId, {
    status: state.status,
    provider: provider.name,
    model: modelUsed,
    promptVersion: PROMPT_VERSION,
    answered,
    askable,
    validationFailures: failures.length,
  });
  return state;
}
