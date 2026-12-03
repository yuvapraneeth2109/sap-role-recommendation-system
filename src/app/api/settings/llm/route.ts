import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { getLlmSettings, LLM_PROVIDERS, publicView, saveLlmSettings } from "@/lib/server/llm-settings";
import { audit } from "@/lib/server/audit";
import { HttpError } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  await requirePermission("viewAnalyses");
  return ok(publicView(await getLlmSettings()));
});

const Save = z.object({
  provider: z.enum(LLM_PROVIDERS),
  model: z.string().trim().min(1).max(100),
  apiKey: z.string().trim().max(500).optional(), // omitted or empty = keep the stored key
  baseUrl: z.string().trim().max(300).default(""),
  azureApiVersion: z.string().trim().max(30).default("2024-10-21"),
});

export const PUT = route(async (req) => {
  const s = await requirePermission("configure");
  const b = await body(req, Save);
  const current = await getLlmSettings();
  if (current.source === "env") throw new HttpError(409, "AI settings come from Vercel environment variables (LLM_API_KEY). Remove them there to manage the key here.");
  if (b.baseUrl && !/^(https:\/\/|http:\/\/localhost)/.test(b.baseUrl)) throw new HttpError(422, "Base URL must start with https://");
  if ((b.provider === "azure" || b.provider === "custom") && !b.baseUrl) throw new HttpError(422, "This provider needs a base URL");
  const apiKey = b.apiKey ? b.apiKey : undefined;
  if (!apiKey && !current.apiKey) throw new HttpError(422, "Enter an API key");
  await saveLlmSettings({ ...b, apiKey });
  await audit(s.username, "config.llm_provider", "config", null, { provider: b.provider, model: b.model, keyChanged: !!apiKey, baseUrl: b.baseUrl });
  return ok(publicView(await getLlmSettings()));
});
