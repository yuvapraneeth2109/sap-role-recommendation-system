import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { chat, llmProvider } from "@/lib/server/llm";
import { HttpError } from "@/lib/server/db";

export const maxDuration = 30;

export const POST = route(async () => {
  await requirePermission("configure");
  const p = await llmProvider();
  if (!p) throw new HttpError(422, "No AI provider configured yet");
  const t0 = Date.now();
  try {
    const r = await chat(p, 'Reply with the JSON object {"ok": true} and nothing else.', "Connection test", 0, 20000);
    return ok({ ok: true, model: r.model, latencyMs: Date.now() - t0, reply: r.text.slice(0, 200) });
  } catch (e) {
    const msg = (e as Error).message;
    const hint = /401|invalid_api_key|Incorrect API key/i.test(msg)
      ? "The API key was rejected — check it was copied completely."
      : /429|quota|insufficient/i.test(msg)
        ? "The key works but the account has no credit/quota. Add billing at platform.openai.com → Billing."
        : /404|model/i.test(msg)
          ? "The model name is not available for this key. Try gpt-4.1-mini or gpt-4o-mini."
          : "";
    throw new HttpError(502, `${msg}${hint ? ` — ${hint}` : ""}`);
  }
});
