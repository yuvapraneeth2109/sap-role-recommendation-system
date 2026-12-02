"use client";

import { useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { Alert, Confidence, Flags, Values } from "@/components/ui";
import type { Decision, Recommendation, RiskFlag } from "@/lib/engine/types";
import { needsAttention } from "./recommendations";

export function FinalReview({ analysisId, recs, decisions, finalized, readOnly, onFinalized, onOpen }: {
  analysisId: string;
  recs: Recommendation[];
  decisions: Record<string, Decision>;
  finalized: boolean;
  readOnly: boolean;
  onFinalized: () => void;
  onOpen: (key: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undecided = recs.filter((r) => !decisions[r.key]);
  const unresolvedRisk = recs.filter((r) => needsAttention(r) && !decisions[r.key]);
  const accepted = recs.filter((r) => decisions[r.key] && decisions[r.key].action !== "reject");
  const rejected = recs.filter((r) => decisions[r.key]?.action === "reject");
  const name = decisions["ROLE_NAME"];

  async function finalize() {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/analyses/${analysisId}/finalize`, { method: "POST" });
      onFinalized();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="grid4">
        <div className="stat">
          <div className="v">{undecided.length}</div>
          <div className="l">undecided</div>
        </div>
        <div className="stat">
          <div className="v">{unresolvedRisk.length}</div>
          <div className="l">unresolved low-confidence / risk</div>
        </div>
        <div className="stat">
          <div className="v">
            {accepted.length} / {rejected.length}
          </div>
          <div className="l">accepted-edited / rejected</div>
        </div>
        <div className="stat">
          <div className="v mono" style={{ fontSize: 15 }}>
            {name?.roleName ?? "—"}
          </div>
          <div className="l">selected role name</div>
        </div>
      </div>

      {unresolvedRisk.length > 0 && (
        <section className="card tight">
          <div style={{ padding: "12px 16px" }}>
            <h2 style={{ margin: 0 }}>Unresolved low-confidence and risk items</h2>
          </div>
          <table>
            <thead>
              <tr>
                <th>Object / field</th>
                <th>Suggested</th>
                <th>Confidence</th>
                <th>Flags</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {unresolvedRisk.map((r) => (
                <tr key={r.key}>
                  <td className="mono">
                    {r.object} / {r.field}
                  </td>
                  <td>
                    <Values values={r.llm?.suggested ?? r.deterministic.suggested} />
                  </td>
                  <td>
                    <Confidence label={r.deterministic.confidence} score={r.deterministic.evidenceScore} />
                  </td>
                  <td>
                    <Flags flags={[...new Set([...r.deterministic.flags, ...(r.llm?.riskFlags ?? [])])] as RiskFlag[]} />
                  </td>
                  <td>
                    <button className="sm" onClick={() => onOpen(r.key)}>
                      Review →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card tight">
        <div style={{ padding: "12px 16px" }}>
          <h2 style={{ margin: 0 }}>Approved authorization set</h2>
        </div>
        <table>
          <thead>
            <tr>
              <th>Object</th>
              <th>Field</th>
              <th>Final values</th>
              <th>Decision</th>
              <th>Reviewer / comment</th>
            </tr>
          </thead>
          <tbody>
            {accepted.map((r) => {
              const d = decisions[r.key];
              return (
                <tr key={r.key}>
                  <td className="mono">{r.object}</td>
                  <td className="mono">{r.field}</td>
                  <td>
                    <Values values={d.values ?? []} suggested />
                  </td>
                  <td>{d.action}</td>
                  <td className="small">
                    {d.reviewer}
                    {d.comment ? ` — ${d.comment}` : ""}
                  </td>
                </tr>
              );
            })}
            {accepted.length === 0 && (
              <tr>
                <td colSpan={5} className="empty">
                  Nothing approved yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {error && <Alert kind="error">{error}</Alert>}
      {finalized ? (
        <Alert kind="success">This analysis is finalized. Decisions are locked; exports reflect the approved set. No role was created in SAP.</Alert>
      ) : (
        !readOnly && (
          <div className="row">
            <button className="primary" disabled={busy || undecided.length > 0 || !name?.roleName} onClick={finalize}>
              Finalize analysis
            </button>
            <span className="small muted">Requires a decision on every item and a selected role name. Phase 1 never writes to SAP.</span>
          </div>
        )
      )}
    </div>
  );
}
