"use client";

import { useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { Alert } from "@/components/ui";
import type { Decision, NameValidation, RoleNameSuggestion } from "@/lib/engine/types";

function Compliance({ v }: { v: NameValidation }) {
  if (v.compliant) return <span className="badge b-ok">✓ Compliant</span>;
  if (v.provisional && v.issues.length === 0) return <span className="badge b-warn">! Provisional</span>;
  return <span className="badge b-err">✕ {v.provisional ? "Provisional · issues" : "Noncompliant"}</span>;
}

const SOURCE: Record<string, string> = { rule: "Rule-based", historical: "Historical pattern", llm: "AI-generated" };

export function RoleNames({ analysisId, names, decision, namingConfigured, readOnly, onNames, onDecided }: {
  analysisId: string;
  names: RoleNameSuggestion[];
  decision?: Decision;
  namingConfigured: boolean;
  readOnly: boolean;
  onNames: (n: RoleNameSuggestion[]) => void;
  onDecided: (d: Record<string, Decision>) => void;
}) {
  const [custom, setCustom] = useState("");
  const [customCheck, setCustomCheck] = useState<NameValidation | null>(null);
  const [comment, setComment] = useState("");
  const [ov, setOv] = useState({ module: "", process: "", access: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(name: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ current: Record<string, Decision> }>(`/api/analyses/${analysisId}/decisions`, { method: "POST", json: { itemKey: "ROLE_NAME", action: "accept", roleName: name, comment } });
      onDecided(r.current);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ roleNames: RoleNameSuggestion[] }>(`/api/analyses/${analysisId}/role-names`, { method: "POST", json: { overrides: Object.fromEntries(Object.entries(ov).filter(([, v]) => v)) } });
      onNames(r.roleNames);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setError(null);
    try {
      const r = await api<{ validation: NameValidation }>(`/api/analyses/${analysisId}/role-names`, { method: "POST", json: { checkName: custom } });
      setCustomCheck(r.validation);
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="stack">
      {!namingConfigured && (
        <Alert kind="warning">
          No organizational naming convention is configured. Every name is <strong>provisional</strong> and cannot be marked compliant. An Application Administrator can set the template under
          Configuration → Role naming.
        </Alert>
      )}
      {decision && (
        <Alert kind={decision.action === "reject" ? "warning" : "success"}>
          Selected role name: <strong className="mono">{decision.roleName ?? "—"}</strong> ({decision.action} by {decision.reviewer})
        </Alert>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      <div className="card tight">
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Name</th>
              <th>Compliance</th>
              <th>Explanation</th>
              {!readOnly && <th />}
            </tr>
          </thead>
          <tbody>
            {names.map((n, i) => (
              <tr key={i}>
                <td>{SOURCE[n.source] ?? n.source}</td>
                <td className="mono">
                  <strong>{n.name}</strong> <span className="small muted">({n.name.length})</span>
                </td>
                <td>
                  <Compliance v={n.validation} />
                  {n.validation.issues.length > 0 && (
                    <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                      {n.validation.issues.map((x, j) => (
                        <li key={j}>{x}</li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="small">{n.explanation}</td>
                {!readOnly && (
                  <td>
                    <button className="sm" disabled={busy} onClick={() => choose(n.name)}>
                      Select
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {!names.some((n) => n.source === "llm") && (
              <tr>
                <td colSpan={5} className="small muted">
                  No AI-generated names yet — run the AI step from the Overview tab.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <div className="grid2">
          <div className="card stack">
            <h3>Custom name</h3>
            <div className="row">
              <input className="mono" value={custom} maxLength={40} onChange={(e) => { setCustom(e.target.value.toUpperCase()); setCustomCheck(null); }} placeholder="Z_..." aria-label="Custom role name" />
              <button onClick={check} disabled={!custom}>
                Check
              </button>
              <button className="primary" onClick={() => choose(custom)} disabled={!custom || busy}>
                Select
              </button>
            </div>
            {customCheck && (
              <div>
                <Compliance v={customCheck} /> <span className="small">{customCheck.issues.join("; ")}</span>
              </div>
            )}
            <div className="field">
              <label htmlFor="ncmt">Comment (required when the name is not compliant)</label>
              <input id="ncmt" style={{ width: "100%" }} value={comment} onChange={(e) => setComment(e.target.value)} />
            </div>
          </div>
          <div className="card stack">
            <h3>Regenerate rule-based name</h3>
            <div className="row">
              <input placeholder="Module (e.g. FI)" value={ov.module} onChange={(e) => setOv({ ...ov, module: e.target.value.toUpperCase() })} aria-label="Module" style={{ width: 110 }} />
              <input placeholder="Process" value={ov.process} onChange={(e) => setOv({ ...ov, process: e.target.value.toUpperCase() })} aria-label="Process" style={{ width: 130 }} />
              <input placeholder="Access (DSP/MNT)" value={ov.access} onChange={(e) => setOv({ ...ov, access: e.target.value.toUpperCase() })} aria-label="Access" style={{ width: 130 }} />
              <button onClick={refresh} disabled={busy}>
                Regenerate
              </button>
            </div>
            <p className="small muted">Leave blank to infer from candidate roles and suggested ACTVT values.</p>
          </div>
        </div>
      )}
    </div>
  );
}
