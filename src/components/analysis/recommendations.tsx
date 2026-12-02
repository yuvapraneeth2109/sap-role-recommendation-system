"use client";

import { useEffect, useMemo, useState } from "react";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Confidence, Flags, Pct, Values } from "@/components/ui";
import { isBroadRange, isFullWildcard } from "@/lib/engine/scoring";
import { displayValue, valueKey, type AuthValue, type Decision, type Recommendation, type RiskFlag } from "@/lib/engine/types";

type Filter = "all" | "undecided" | "attention" | "decided";
const ATTENTION: RiskFlag[] = ["WILDCARD", "BROAD_RANGE", "SENSITIVE", "CONFLICTING_HISTORY", "NO_HISTORY", "INSUFFICIENT_EVIDENCE", "PATTERN_WILDCARD"];

export function needsAttention(r: Recommendation) {
  return r.deterministic.confidence === "Low" || r.deterministic.requiresAck || r.deterministic.flags.some((f) => ATTENTION.includes(f)) || (r.llm?.riskFlags ?? []).some((f) => ATTENTION.includes(f));
}

function DecisionBadge({ d }: { d?: Decision }) {
  if (!d) return <span className="badge b-neutral">○ Undecided</span>;
  if (d.action === "reject") return <span className="badge b-err">✕ Rejected</span>;
  if (d.action === "edit") return <span className="badge b-info">✎ Edited</span>;
  return <span className="badge b-ok">✓ Accepted</span>;
}

function ValueEditor({ values, onChange, disabled }: { values: AuthValue[]; onChange: (v: AuthValue[]) => void; disabled: boolean }) {
  return (
    <div className="stack">
      {values.map((v, i) => (
        <div className="row" key={i}>
          <input aria-label={`Value ${i + 1} from`} className="mono" style={{ width: 130 }} value={v.low} disabled={disabled} onChange={(e) => onChange(values.map((x, j) => (j === i ? { ...x, low: e.target.value } : x)))} />
          <span className="muted">to</span>
          <input aria-label={`Value ${i + 1} to`} className="mono" style={{ width: 130 }} value={v.high} placeholder="(single value)" disabled={disabled} onChange={(e) => onChange(values.map((x, j) => (j === i ? { ...x, high: e.target.value } : x)))} />
          <button className="sm ghost" aria-label={`Remove value ${i + 1}`} disabled={disabled} onClick={() => onChange(values.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <div>
        <button className="sm" disabled={disabled} onClick={() => onChange([...values, { low: "", high: "" }])}>
          + Add value
        </button>
      </div>
    </div>
  );
}

function Detail({ rec, decision, analysisId, readOnly, onDecided }: { rec: Recommendation; decision?: Decision; analysisId: string; readOnly: boolean; onDecided: (d: Record<string, Decision>) => void }) {
  const initial = decision?.values ?? rec.llm?.suggested ?? rec.deterministic.suggested;
  const [values, setValues] = useState<AuthValue[]>(initial);
  const [comment, setComment] = useState(decision?.comment ?? "");
  const [ack, setAck] = useState(decision?.wildcardAcknowledged ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValues(decision?.values ?? rec.llm?.suggested ?? rec.deterministic.suggested);
    setComment(decision?.comment ?? "");
    setAck(decision?.wildcardAcknowledged ?? false);
    setError(null);
  }, [rec.key, decision, rec.llm, rec.deterministic.suggested]);

  const risky = (vs: AuthValue[]) => vs.some((v) => isFullWildcard(v) || isBroadRange(v));
  const known = new Set([...rec.values.map(valueKey), ...rec.proposals.map(valueKey)]);
  const unsupported = values.filter((v) => !known.has(valueKey({ low: v.low.trim(), high: v.high.trim() })));

  async function decide(action: "accept" | "edit" | "reject", vals: AuthValue[] | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ current: Record<string, Decision> }>(`/api/analyses/${analysisId}/decisions`, {
        method: "POST",
        json: { itemKey: rec.key, action, values: vals, comment, wildcardAcknowledged: ack },
      });
      onDecided(res.current);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const appVals = rec.deterministic.suggested;
  const aiVals = rec.llm?.suggested ?? null;

  return (
    <div className="stack">
      <div className="row between">
        <h2 style={{ margin: 0 }}>
          <span className="mono">{rec.object}</span> / <span className="mono">{rec.field}</span>
        </h2>
        <DecisionBadge d={decision} />
      </div>

      <div className="card stack">
        <h3>USOBT_C (SU24) mapping</h3>
        <div className="small">
          Required by <span className="mono">{rec.tcodes.join(", ")}</span> · {rec.eligibleRoleCount} eligible role(s), {rec.relevantRoleCount} with AGR_1251 values
        </div>
        <table>
          <thead>
            <tr>
              <th>Proposal value</th>
              <th>Transactions</th>
            </tr>
          </thead>
          <tbody>
            {rec.proposals.map((p, i) => (
              <tr key={i}>
                <td>
                  <span className="value">{displayValue(p)}</span>
                  {p.low.startsWith("$") && <span className="small muted"> org level</span>}
                </td>
                <td className="mono small">{p.tcodes.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card stack">
        <div className="row between">
          <h3 style={{ margin: 0 }}>Application suggestion (deterministic)</h3>
          <Confidence label={rec.deterministic.confidence} score={rec.deterministic.evidenceScore} />
        </div>
        <div>
          <Values values={appVals} suggested /> <span className="small muted">{rec.deterministic.type.replace(/_/g, " ")}</span>
        </div>
        <p className="small">{rec.deterministic.reason}</p>
        <Flags flags={rec.deterministic.flags} />
      </div>

      <div className="card stack">
        <h3 style={{ margin: 0 }}>AI suggestion</h3>
        {rec.llm ? (
          <>
            <div>
              <Values values={rec.llm.suggested} suggested /> <span className="small muted">{rec.llm.type.replace(/_/g, " ")}</span>
            </div>
            <p className="small">{rec.llm.reason}</p>
            {rec.llm.supportingRoles.length > 0 && (
              <div className="small">
                Supporting roles: <span className="mono">{rec.llm.supportingRoles.slice(0, 10).join(", ")}</span>
                {rec.llm.supportingRoles.length > 10 ? ` +${rec.llm.supportingRoles.length - 10}` : ""}
              </div>
            )}
            <Flags flags={rec.llm.riskFlags} />
          </>
        ) : rec.llmRejected?.length ? (
          <Alert kind="warning">AI output for this item was rejected by validation: {rec.llmRejected.join("; ")}</Alert>
        ) : (
          <p className="small muted">{rec.object === "S_TCODE" ? "Not sent to the AI — start authorization is deterministic." : "No AI suggestion (AI step not run, unavailable, or skipped)."}</p>
        )}
      </div>

      <div className="card tight">
        <div style={{ padding: "12px 16px 4px" }}>
          <h3>
            Historical AGR_1251 evidence ({rec.values.length}
            {rec.truncatedValueCount ? ` of ${rec.values.length + rec.truncatedValueCount}` : ""} values)
          </h3>
        </div>
        <div className="tablewrap" style={{ maxHeight: 360 }}>
          <table>
            <thead>
              <tr>
                <th>Value</th>
                <th className="num">Roles</th>
                <th>Consistency</th>
                <th>Tcode cov.</th>
                <th>Score</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              {rec.values.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No historical values — insufficient evidence.
                  </td>
                </tr>
              )}
              {rec.values.map((v) => (
                <tr key={valueKey(v)}>
                  <td>
                    <span className={`value${rec.deterministic.suggested.some((s) => valueKey(s) === valueKey(v)) ? " suggested" : ""}`}>{v.display}</span>
                    {!v.inProposal && <div className="small muted">outside SU24</div>}
                    {!readOnly && (
                      <div>
                        <button className="sm ghost" onClick={() => !values.some((x) => valueKey(x) === valueKey(v)) && setValues([...values, { low: v.low, high: v.high }])}>
                          + use
                        </button>
                      </div>
                    )}
                  </td>
                  <td className="num" title={v.roles.slice(0, 40).join(", ")}>
                    {v.roleCount}
                    <div className="small muted">{v.records} rec.</div>
                  </td>
                  <td>
                    <Pct value={v.consistencyPct} />
                    <div className="small muted">cov. {v.roleCoveragePct}%</div>
                  </td>
                  <td className="small">
                    {v.tcodeCoveragePct}%<div className="muted mono">{v.tcodes.join(", ")}</div>
                  </td>
                  <td>
                    <Confidence label={v.confidence} score={v.evidenceScore} />
                  </td>
                  <td>
                    <Flags flags={v.flags} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card stack">
        <h3 style={{ margin: 0 }}>Decision</h3>
        {decision && (
          <div className="small">
            Current: <strong>{decision.action}</strong> by {decision.reviewer} · {fmtDate(decision.decidedAt)}
            {decision.values && (
              <>
                {" "}
                · <Values values={decision.values} />
              </>
            )}
          </div>
        )}
        {readOnly ? (
          <p className="small muted">Read-only.</p>
        ) : (
          <>
            <ValueEditor values={values} onChange={setValues} disabled={busy} />
            {unsupported.length > 0 && <Alert kind="warning">Values not found in the historical or SU24 evidence: {unsupported.map(displayValue).join(", ")}. A comment is required.</Alert>}
            {risky(values) || risky(appVals) || (aiVals && risky(aiVals)) ? (
              <label className="check">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span>I acknowledge this includes a wildcard (*) or broad range that grants elevated access.</span>
              </label>
            ) : null}
            <div className="field">
              <label htmlFor="cmt">Comment</label>
              <textarea id="cmt" rows={2} style={{ fontFamily: "var(--sans)" }} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Required for reject and for values outside the evidence" />
            </div>
            {error && <Alert kind="error">{error}</Alert>}
            <div className="row">
              <button className="primary" disabled={busy || appVals.length === 0} onClick={() => decide("accept", appVals)} title={appVals.length === 0 ? "Manual review: edit values instead" : ""}>
                ✓ Accept app suggestion
              </button>
              {aiVals && (
                <button disabled={busy || aiVals.length === 0} onClick={() => decide("accept", aiVals)}>
                  ✓ Accept AI suggestion
                </button>
              )}
              <button disabled={busy || values.length === 0 || values.some((v) => v.low.trim() === "" && v.high.trim() !== "")} onClick={() => decide("edit", values.map((v) => ({ low: v.low.trim(), high: v.high.trim() })))}>
                ✎ Save edited values
              </button>
              <button className="danger" disabled={busy} onClick={() => decide("reject", null)}>
                ✕ Reject
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function Recommendations({ recs, decisions, analysisId, readOnly, onDecided, focusKey }: { recs: Recommendation[]; decisions: Record<string, Decision>; analysisId: string; readOnly: boolean; onDecided: (d: Record<string, Decision>) => void; focusKey?: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(focusKey ?? recs[0]?.key ?? null);
  useEffect(() => {
    if (focusKey) {
      setSel(focusKey);
      setFilter("all");
    }
  }, [focusKey]);

  const rows = useMemo(() => {
    const s = q.trim().toUpperCase();
    return recs.filter((r) => {
      if (s && !r.object.includes(s) && !r.field.includes(s) && !r.tcodes.some((t) => t.includes(s))) return false;
      if (filter === "undecided") return !decisions[r.key];
      if (filter === "decided") return !!decisions[r.key];
      if (filter === "attention") return needsAttention(r);
      return true;
    });
  }, [recs, decisions, filter, q]);

  const selected = recs.find((r) => r.key === sel) ?? null;
  const decidedCount = recs.filter((r) => decisions[r.key]).length;

  function move(delta: number) {
    const i = rows.findIndex((r) => r.key === sel);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + delta))];
    if (next) setSel(next.key);
  }

  return (
    <div className="split">
      <div className="stack">
        <div className="row">
          <input aria-label="Search object, field or transaction" placeholder="Search object / field / tcode" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All ({recs.length})</option>
            <option value="undecided">Undecided ({recs.length - decidedCount})</option>
            <option value="attention">Needs attention ({recs.filter(needsAttention).length})</option>
            <option value="decided">Decided ({decidedCount})</option>
          </select>
          <span className="small muted">Use ↑/↓ to move between items.</span>
        </div>
        <div className="card tight">
          <div
            className="tablewrap"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                move(1);
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                move(-1);
              }
            }}
          >
            <table>
              <thead>
                <tr>
                  <th>Object / field</th>
                  <th>Suggested</th>
                  <th>Confidence</th>
                  <th>Flags</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const showObject = i === 0 || rows[i - 1].object !== r.object;
                  return (
                    <tr key={r.key} className={`clickable${r.key === sel ? " selected" : ""}`} onClick={() => setSel(r.key)} aria-selected={r.key === sel}>
                      <td>
                        <div className="mono" style={{ fontWeight: showObject ? 650 : 400, color: showObject ? undefined : "var(--ink-3)" }}>
                          {r.object}
                        </div>
                        <div className="mono small">{r.field}</div>
                      </td>
                      <td>
                        <Values values={r.llm?.suggested ?? r.deterministic.suggested} suggested />
                        {r.llm && <div className="small muted">AI</div>}
                      </td>
                      <td>
                        <Confidence label={r.deterministic.confidence} />
                      </td>
                      <td>
                        <Flags flags={[...new Set([...r.deterministic.flags, ...(r.llm?.riskFlags ?? [])])].slice(0, 3) as RiskFlag[]} />
                      </td>
                      <td>
                        <DecisionBadge d={decisions[r.key]} />
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="empty">
                      Nothing matches.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="sticky" style={{ maxHeight: "calc(100vh - 24px)", overflow: "auto" }}>
        {selected ? (
          <Detail rec={selected} decision={decisions[selected.key]} analysisId={analysisId} readOnly={readOnly} onDecided={onDecided} />
        ) : (
          <div className="card empty">Select a recommendation.</div>
        )}
      </div>
    </div>
  );
}
