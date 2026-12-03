"use client";

import { useEffect, useState } from "react";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner } from "@/components/ui";
import { useCan } from "@/components/shell";
import type { AppConfig, NamingSegment } from "@/lib/engine/config";
import { LlmSettingsCard } from "@/components/llm-settings";

interface ConfigResp {
  version: number;
  config: AppConfig;
  defaults: AppConfig;
  updatedBy: string;
  updatedAt: string | null;
  llmProvider: { name: string; model: string } | null;
}

type Path = (string | number)[];

function get(o: unknown, p: Path): unknown {
  return p.reduce<unknown>((a, k) => (a as Record<string | number, unknown>)?.[k], o);
}
function set<T>(o: T, p: Path, v: unknown): T {
  const c = structuredClone(o) as Record<string | number, unknown>;
  let cur = c;
  for (let i = 0; i < p.length - 1; i++) cur = cur[p[i]] as Record<string | number, unknown>;
  cur[p[p.length - 1]] = v;
  return c as T;
}

export default function ConfigPage() {
  const canEdit = useCan("configure");
  const [data, setData] = useState<ConfigResp | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = () =>
    api<ConfigResp>("/api/config")
      .then((d) => {
        setData(d);
        setCfg(d.config);
      })
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    load();
  }, []);

  if (!cfg || !data)
    return error ? (
      <Alert kind="error">{error}</Alert>
    ) : (
      <div className="empty">
        <Spinner />
      </div>
    );

  const num = (p: Path, label: string, help?: string, step = 0.01) => (
    <div className="field">
      <label>{label}</label>
      <input type="number" step={step} value={String(get(cfg, p))} disabled={!canEdit} onChange={(e) => setCfg(set(cfg, p, e.target.value === "" ? 0 : Number(e.target.value)))} style={{ width: 120 }} />
      {help && <div className="help">{help}</div>}
    </div>
  );
  const bool = (p: Path, label: string) => (
    <label className="check field">
      <input type="checkbox" checked={!!get(cfg, p)} disabled={!canEdit} onChange={(e) => setCfg(set(cfg, p, e.target.checked))} />
      <span>{label}</span>
    </label>
  );
  const text = (p: Path, label: string, help?: string) => (
    <div className="field">
      <label>{label}</label>
      <input value={String(get(cfg, p) ?? "")} disabled={!canEdit} onChange={(e) => setCfg(set(cfg, p, e.target.value))} />
      {help && <div className="help">{help}</div>}
    </div>
  );
  const list = (p: Path, label: string, help?: string) => (
    <div className="field">
      <label>{label}</label>
      <textarea
        rows={2}
        defaultValue={(get(cfg, p) as string[]).join(", ")}
        disabled={!canEdit}
        onBlur={(e) => setCfg(set(cfg, p, e.target.value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)))}
      />
      {help && <div className="help">{help}</div>}
    </div>
  );

  async function save() {
    setError(null);
    setMsg(null);
    try {
      const r = await api<{ version: number }>("/api/config", { method: "PUT", json: { config: cfg } });
      setMsg(`Saved as configuration version ${r.version}. New analyses use it; existing analyses keep the version they ran with.`);
      load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const segs = cfg.naming.segments;
  const setSeg = (i: number, patch: Partial<NamingSegment>) => setCfg(set(cfg, ["naming", "segments"], segs.map((s, j) => (j === i ? { ...s, ...patch } : s))));

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Configuration</h1>
          <p className="muted">
            Version {data.version} · updated {fmtDate(data.updatedAt)} by {data.updatedBy}. Every change is versioned and audited.
          </p>
        </div>
        {canEdit && (
          <div className="row">
            <button onClick={() => setCfg(structuredClone(data.defaults))}>Reset form to defaults</button>
            <button className="primary" onClick={save}>
              Save new version
            </button>
          </div>
        )}
      </div>
      {!canEdit && <Alert kind="info">Read-only. Only Application Administrators can change configuration.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      {msg && <Alert kind="success">{msg}</Alert>}

      <LlmSettingsCard canEdit={canEdit} />

      <section className="card">
        <h2>Role naming convention</h2>
        {bool(["naming", "configured"], "Organization naming template is configured (until checked, all names are provisional)")}
        <div className="grid4">
          {text(["naming", "separator"], "Separator")}
          {num(["naming", "maxLength"], "Max length", "SAP limit is 30", 1)}
          {text(["naming", "regex"], "Allowed pattern (regex)")}
          {list(["naming", "allowedPrefixes"], "Allowed prefixes", "Customer namespace, e.g. Z, Y")}
          {list(["naming", "reservedPrefixes"], "Reserved prefixes")}
          {text(["naming", "singleRoleIndicator"], "Single-role indicator")}
          {text(["naming", "compositeRoleIndicator"], "Composite-role indicator")}
          {list(["naming", "examples"], "Valid examples (5–10)", "Sent to the AI as naming context")}
        </div>
        <h3>Segments (in order)</h3>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Required</th>
              <th>Allowed values</th>
              <th>Default</th>
              <th>Max length</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {segs.map((s, i) => (
              <tr key={i}>
                <td>
                  <input value={s.name} disabled={!canEdit} onChange={(e) => setSeg(i, { name: e.target.value.toUpperCase() })} style={{ width: 110 }} />
                </td>
                <td>
                  <input type="checkbox" checked={s.required} disabled={!canEdit} onChange={(e) => setSeg(i, { required: e.target.checked })} />
                </td>
                <td>
                  <input
                    defaultValue={s.allowedValues.join(", ")}
                    disabled={!canEdit}
                    onBlur={(e) => setSeg(i, { allowedValues: e.target.value.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean) })}
                    placeholder="(any)"
                  />
                </td>
                <td>
                  <input value={s.defaultValue} disabled={!canEdit} onChange={(e) => setSeg(i, { defaultValue: e.target.value.toUpperCase() })} style={{ width: 90 }} />
                </td>
                <td>
                  <input type="number" value={s.maxLength} disabled={!canEdit} onChange={(e) => setSeg(i, { maxLength: Number(e.target.value) })} style={{ width: 70 }} />
                </td>
                <td>
                  {canEdit && (
                    <button className="sm ghost" onClick={() => setCfg(set(cfg, ["naming", "segments"], segs.filter((_, j) => j !== i)))}>
                      ✕
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {canEdit && (
          <button className="sm" onClick={() => setCfg(set(cfg, ["naming", "segments"], [...segs, { name: "SEGMENT", required: false, allowedValues: [], defaultValue: "", maxLength: 10 }]))}>
            + Add segment
          </button>
        )}
        <p className="help">Known segment names filled automatically: PREFIX (default value), MODULE, PROCESS, ACCESS (DSP/MNT from suggested ACTVT), SEQ (uniqueness number).</p>
      </section>

      <div className="grid2">
        <section className="card">
          <h2>Role relevance weights</h2>
          <div className="grid3">
            {num(["weights", "relevance", "coverage"], "Transaction coverage")}
            {num(["weights", "relevance", "count"], "Match count")}
            {num(["weights", "relevance", "support"], "Historical support")}
          </div>
          <p className="help">Must add up to 1.0. Spec default 0.60 / 0.25 / 0.15.</p>
          <h2>Evidence score weights</h2>
          <div className="grid4">
            {num(["weights", "evidence", "roleCoverage"], "Role coverage")}
            {num(["weights", "evidence", "consistency"], "Consistency")}
            {num(["weights", "evidence", "tcodeCoverage"], "Tcode coverage")}
            {num(["weights", "evidence", "volume"], "Volume")}
          </div>
          <p className="help">Must add up to 1.0. Spec default 0.40 / 0.30 / 0.20 / 0.10.</p>
        </section>
        <section className="card">
          <h2>Thresholds</h2>
          <div className="grid3">
            {num(["thresholds", "minSupportingRoles"], "Min supporting roles", "Below this, score is capped", 1)}
            {num(["thresholds", "lowEvidenceCap"], "Cap when below min", undefined, 1)}
            {num(["thresholds", "highMin"], "High from", undefined, 1)}
            {num(["thresholds", "mediumMin"], "Medium from", undefined, 1)}
            {num(["thresholds", "inclusionConsistency"], "Inclusion consistency", "Share of roles that must hold a value")}
            {num(["thresholds", "conflictMinority"], "Conflict minority", "Minority share that flags a conflict")}
            {num(["thresholds", "volumeSaturation"], "Volume saturation", "Records for full volume score", 1)}
            {num(["thresholds", "maxValuesPerField"], "Max values shown", undefined, 1)}
          </div>
        </section>
      </div>

      <div className="grid2">
        <section className="card">
          <h2>USOBT_C and risk</h2>
          {list(["usobt", "includedTypes"], "USOBT_C types used", "TR = transactions. Add RF/HS only if you analyse those.")}
          {bool(["usobt", "excludeBeyondProposal"], "Exclude historical values outside the SU24 proposal from suggestions (still shown as evidence)")}
          {list(["risk", "sensitiveObjects"], "Sensitive authorization objects")}
          {list(["risk", "sensitiveActvt"], "Sensitive ACTVT values")}
        </section>
        <section className="card">
          <h2>AI step (LLM)</h2>
          <p className="small">
            Provider: {data.llmProvider ? <code>{data.llmProvider.name} · {data.llmProvider.model}</code> : <span className="badge b-warn">! not configured — add a key in “AI provider” at the top of this page</span>}
          </p>
          {bool(["llm", "enabled"], "AI step enabled")}
          <div className="grid3">
            {num(["llm", "temperature"], "Temperature", "Low = deterministic")}
            {num(["llm", "maxItemsPerCall"], "Items per call", undefined, 1)}
            {num(["llm", "timeoutMs"], "Timeout (ms)", undefined, 1000)}
          </div>
          <div className="field">
            <label>Role identity sent to the AI</label>
            <select value={cfg.llm.roleIdentity} disabled={!canEdit} onChange={(e) => setCfg(set(cfg, ["llm", "roleIdentity"], e.target.value))}>
              <option value="aliases">Anonymized aliases (R1, R2…)</option>
              <option value="names">Real role names</option>
            </select>
          </div>
          {bool(["llm", "sendHistoricalNamesForNaming"], "Send top-20 historical role names as naming context")}
        </section>
      </div>

      <div className="grid2">
        <section className="card">
          <h2>Data and retention</h2>
          <div className="grid3">
            {num(["data", "freshnessDays"], "Freshness warning (days)", undefined, 1)}
            {num(["retention", "analysisDays"], "Keep analyses (days)", undefined, 1)}
            {num(["retention", "auditDays"], "Keep audit log (days)", undefined, 1)}
          </div>
          {bool(["data", "purgeSupersededRows"], "Delete rows of superseded snapshots (saves database space; metadata is kept)")}
        </section>
        <section className="card">
          <h2>Segregation of duties</h2>
          {bool(["sod", "allowCombinedAdminAndApprover"], "Allow one user to be both Application Administrator and approving Security Administrator (not recommended)")}
        </section>
      </div>
    </div>
  );
}
