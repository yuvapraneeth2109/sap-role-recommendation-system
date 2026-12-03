"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { Alert, Spinner } from "@/components/ui";

interface View {
  provider: string;
  model: string;
  baseUrl: string;
  azureApiVersion: string;
  source: "env" | "database" | "none";
  keyHint: string | null;
}

const MODELS: Record<string, string> = {
  openai: "gpt-4.1-mini",
  groq: "llama-3.3-70b-versatile",
  openrouter: "openai/gpt-4.1-mini",
  azure: "",
  custom: "",
};

export function LlmSettingsCard({ canEdit }: { canEdit: boolean }) {
  const [v, setV] = useState<View | null>(null);
  const [form, setForm] = useState({ provider: "openai", model: "gpt-4.1-mini", apiKey: "", baseUrl: "", azureApiVersion: "2024-10-21" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    api<View>("/api/settings/llm")
      .then((d) => {
        setV(d);
        setForm((f) => ({ ...f, provider: d.provider, model: d.model, baseUrl: d.baseUrl, azureApiVersion: d.azureApiVersion }));
      })
      .catch((e) => setMsg({ kind: "error", text: errorText(e) }));
  }, []);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const d = await api<View>("/api/settings/llm", { method: "PUT", json: { ...form, apiKey: form.apiKey || undefined } });
      setV(d);
      setForm((f) => ({ ...f, apiKey: "" }));
      const t = await api<{ model: string; latencyMs: number }>("/api/settings/llm/test", { method: "POST" });
      setMsg({ kind: "success", text: `Saved and tested: ${t.model} answered in ${t.latencyMs} ms. The AI step is ready — open an analysis and click "Run AI step".` });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!v) return <div className="card">{msg ? <Alert kind="error">{msg.text}</Alert> : <Spinner label="Loading AI settings…" />}</div>;
  const fromEnv = v.source === "env";

  return (
    <section className="card stack" id="ai-provider">
      <div className="row between">
        <h2 style={{ margin: 0 }}>AI provider</h2>
        {v.keyHint ? <span className="badge b-ok">✓ Key saved {v.keyHint}</span> : <span className="badge b-warn">! No key</span>}
      </div>
      {fromEnv && <Alert kind="info">Managed by Vercel environment variables ({v.provider} · {v.model}). Remove LLM_API_KEY in Vercel to manage it here.</Alert>}
      <p className="small muted">The key is stored only on the server (your database) and is never shown again or sent to the browser. Only filtered evidence is sent to the provider.</p>
      <div className="grid3">
        <div className="field">
          <label htmlFor="lp">Provider</label>
          <select id="lp" value={form.provider} disabled={!canEdit || fromEnv} onChange={(e) => setForm({ ...form, provider: e.target.value, model: MODELS[e.target.value] || form.model })}>
            <option value="openai">OpenAI</option>
            <option value="azure">Azure OpenAI</option>
            <option value="groq">Groq</option>
            <option value="openrouter">OpenRouter</option>
            <option value="custom">Other OpenAI-compatible</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="lm">Model</label>
          <input id="lm" value={form.model} disabled={!canEdit || fromEnv} onChange={(e) => setForm({ ...form, model: e.target.value })} />
          <div className="help">{form.provider === "azure" ? "Your deployment name" : "e.g. gpt-4.1-mini (good + cheap) or gpt-4.1"}</div>
        </div>
        <div className="field">
          <label htmlFor="lk">API key</label>
          <input id="lk" type="password" autoComplete="off" placeholder={v.keyHint ? `${v.keyHint} (leave blank to keep)` : "sk-..."} value={form.apiKey} disabled={!canEdit || fromEnv} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} style={{ width: "100%" }} />
        </div>
        {(form.provider === "azure" || form.provider === "custom") && (
          <div className="field">
            <label htmlFor="lb">Base URL</label>
            <input id="lb" value={form.baseUrl} placeholder="https://<resource>.openai.azure.com/openai/deployments/<deployment>" disabled={!canEdit || fromEnv} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} style={{ width: "100%" }} />
          </div>
        )}
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {canEdit && !fromEnv && (
        <div>
          <button className="primary" onClick={save} disabled={busy}>
            {busy ? <Spinner label="Saving and testing…" /> : "Save and test connection"}
          </button>
        </div>
      )}
    </section>
  );
}
