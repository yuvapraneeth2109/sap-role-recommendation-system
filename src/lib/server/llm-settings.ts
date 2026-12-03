import "server-only";
import { db } from "./db";

// AI provider settings. Environment variables (LLM_PROVIDER / LLM_API_KEY / LLM_MODEL) win when set;
// otherwise the settings saved from the Configuration page are used. The API key is stored server-side
// only and is never returned to the browser (only its last 4 characters).

export const LLM_PROVIDERS = ["openai", "azure", "groq", "openrouter", "custom"] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

export interface LlmSettings {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  azureApiVersion: string;
  source: "env" | "database" | "none";
}

export interface ProviderEndpoint {
  name: string;
  url: string;
  headers: Record<string, string>;
  model: string;
}

const KEYS = ["llm_provider", "llm_model", "llm_api_key", "llm_base_url", "llm_azure_api_version"] as const;

export async function getLlmSettings(): Promise<LlmSettings> {
  if (process.env.LLM_API_KEY) {
    return {
      provider: (process.env.LLM_PROVIDER || "openai").toLowerCase(),
      model: process.env.LLM_MODEL || "",
      apiKey: process.env.LLM_API_KEY,
      baseUrl: process.env.LLM_BASE_URL || "",
      azureApiVersion: process.env.AZURE_OPENAI_API_VERSION || "2024-10-21",
      source: "env",
    };
  }
  const sql = await db();
  const rows = await sql`select key, value from app_secrets where key = any(${[...KEYS]}::text[])`;
  const m = new Map(rows.map((r) => [r.key as string, r.value as string]));
  const apiKey = m.get("llm_api_key") ?? "";
  return {
    provider: m.get("llm_provider") ?? "openai",
    model: m.get("llm_model") ?? "gpt-4.1-mini",
    apiKey,
    baseUrl: m.get("llm_base_url") ?? "",
    azureApiVersion: m.get("llm_azure_api_version") ?? "2024-10-21",
    source: apiKey ? "database" : "none",
  };
}

export async function saveLlmSettings(s: { provider: string; model: string; apiKey?: string; baseUrl: string; azureApiVersion: string }) {
  const sql = await db();
  const entries: [string, string][] = [
    ["llm_provider", s.provider],
    ["llm_model", s.model],
    ["llm_base_url", s.baseUrl],
    ["llm_azure_api_version", s.azureApiVersion],
  ];
  if (s.apiKey !== undefined) entries.push(["llm_api_key", s.apiKey]);
  await sql.begin(async (tx) => {
    for (const [key, value] of entries) {
      await tx`insert into app_secrets (key, value) values (${key}, ${value}) on conflict (key) do update set value = excluded.value, created_at = now()`;
    }
  });
}

export function toEndpoint(s: LlmSettings): ProviderEndpoint | null {
  const name = s.provider.toLowerCase();
  const key = s.apiKey;
  const model = s.model;
  if (!key || !model) return null;
  const base = s.baseUrl.replace(/\/+$/, "");
  switch (name) {
    case "azure":
      if (!base) return null;
      return { name, model, url: `${base}/chat/completions?api-version=${encodeURIComponent(s.azureApiVersion || "2024-10-21")}`, headers: { "api-key": key } };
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

export function publicView(s: LlmSettings) {
  return {
    provider: s.provider,
    model: s.model,
    baseUrl: s.baseUrl,
    azureApiVersion: s.azureApiVersion,
    source: s.source,
    keyHint: s.apiKey ? `••••${s.apiKey.slice(-4)}` : null,
  };
}
