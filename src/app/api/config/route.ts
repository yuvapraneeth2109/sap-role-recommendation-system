import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { getConfig, saveConfig } from "@/lib/server/config-store";
import { validateConfig, DEFAULT_CONFIG } from "@/lib/engine/config";
import { HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";
import { llmProvider } from "@/lib/server/llm";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  await requirePermission("viewAnalyses");
  const c = await getConfig();
  const p = await llmProvider();
  return ok({ ...c, defaults: DEFAULT_CONFIG, llmProvider: p ? { name: p.name, model: p.model } : null });
});

export const PUT = route(async (req) => {
  const s = await requirePermission("configure");
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
  const v = validateConfig((json as { config?: unknown })?.config);
  if (!v.ok) throw new HttpError(422, "Configuration is invalid", v.issues);
  const before = await getConfig();
  const version = await saveConfig(v.config, s.username);
  await audit(s.username, "config.update", "config", String(version), { previousVersion: before.version, config: v.config });
  return ok({ version });
});
