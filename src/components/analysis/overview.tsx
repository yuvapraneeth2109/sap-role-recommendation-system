"use client";

import Link from "next/link";
import { fmtDate } from "@/lib/client/api";
import { Alert, Spinner } from "@/components/ui";
import type { Summary } from "./types";

export function Overview({ s, onRunAi, aiBusy, aiProgress, canRun }: { s: Summary; onRunAi: () => void; aiBusy: boolean; aiProgress: string; canRun: boolean }) {
  const r = s.summary;
  const errors = r.warnings.filter((w) => w.severity === "error");
  const others = r.warnings.filter((w) => w.severity !== "error");
  const llmKind = s.llm.status === "completed" ? "success" : s.llm.status === "partial" || s.llm.status === "pending" ? "warning" : s.llm.status === "running" ? "info" : "error";

  return (
    <div className="stack">
      {errors.map((w, i) => (
        <Alert key={`e${i}`} kind="error">
          {w.message}
        </Alert>
      ))}
      {others.map((w, i) => (
        <Alert key={`w${i}`} kind={w.severity === "warning" ? "warning" : "info"}>
          {w.message}
        </Alert>
      ))}

      <div className="grid4">
        <div className="stat">
          <div className="v">{r.input.valid.length}</div>
          <div className="l">input transactions</div>
        </div>
        <div className="stat">
          <div className="v">{s.counts.candidateRoles.toLocaleString()}</div>
          <div className="l">candidate roles</div>
        </div>
        <div className="stat">
          <div className="v">{s.counts.recommendations}</div>
          <div className="l">object-field recommendations</div>
        </div>
        <div className="stat">
          <div className="v">{r.stats.historicalRecordCount.toLocaleString()}</div>
          <div className="l">AGR_1251 records used · {s.durationMs} ms</div>
        </div>
      </div>

      <div className="split">
        <section className="card stack">
          <h2>Transactions</h2>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Transaction</th>
                  <th className="num">Roles found</th>
                  <th>USOBT_C</th>
                  <th className="num">Object-fields</th>
                </tr>
              </thead>
              <tbody>
                {r.tcodeStatus.map((t) => (
                  <tr key={t.tcode}>
                    <td className="mono">{t.tcode}</td>
                    <td className="num">{t.rolesFound === 0 ? <span className="badge b-warn">! 0</span> : t.rolesFound.toLocaleString()}</td>
                    <td>{t.inUsobt ? <span className="badge b-ok">✓ mapped</span> : <span className="badge b-err">✕ no mapping</span>}</td>
                    <td className="num">{t.objectFieldCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.input.rejected.length > 0 && (
            <Alert kind="warning">
              Rejected input: {r.input.rejected.map((x) => `${x.input} (${x.reason})`).join("; ")}
            </Alert>
          )}
        </section>

        <section className="stack">
          <div className="card stack">
            <h2>AI recommendation step</h2>
            <Alert kind={llmKind}>
              <strong>{s.llm.status.replace("_", " ")}</strong>
              {s.llm.status === "unavailable" && (
                <>
                  {" "}— <a href="/config#ai-provider">add an API key</a>, then re-run.
                </>
              )}
              {s.llm.message ? ` — ${s.llm.message}` : s.llm.status === "pending" ? " — not yet run" : ""}
            </Alert>
            <p className="small muted">
              The AI receives only the filtered evidence (USOBT_C scope + aggregated AGR_1251 values, role aliases). Its output is schema-validated; invented objects, fields or values are rejected and the
              deterministic scores are never overwritten.
            </p>
            {s.llm.provider && (
              <div className="small">
                {s.llm.provider} · <code>{s.llm.model}</code> · prompt {s.llm.promptVersion}
              </div>
            )}
            {canRun && s.status !== "finalized" && (
              <div className="row">
                <button className="primary" onClick={onRunAi} disabled={aiBusy}>
                  {aiBusy ? <Spinner label={`Running AI step — ${aiProgress}…`} /> : s.llm.status === "pending" ? "Run AI step" : s.llm.status === "running" ? "Restart AI step" : "Re-run AI step"}
                </button>
              </div>
            )}
            {!!s.llm.validationFailures?.length && (
              <details>
                <summary className="small">{s.llm.validationFailures.length} validation failure(s) — rejected model output</summary>
                <ul className="small">
                  {s.llm.validationFailures.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </details>
            )}
            {!!s.llm.notes?.length && (
              <details>
                <summary className="small">{s.llm.notes.length} guardrail note(s)</summary>
                <ul className="small">
                  {s.llm.notes.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              </details>
            )}
            {s.llmCalls.length > 0 && (
              <details>
                <summary className="small">LLM call log ({s.llmCalls.length})</summary>
                <table>
                  <thead>
                    <tr>
                      <th>Batch</th>
                      <th>Try</th>
                      <th>Status</th>
                      <th className="num">ms</th>
                      <th>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.llmCalls.map((c, i) => (
                      <tr key={i}>
                        <td>{c.batch}</td>
                        <td>{c.attempt}</td>
                        <td>
                          {c.status}
                          {c.validation_errors?.length ? <div className="small muted">{c.validation_errors.slice(0, 2).join("; ")}</div> : null}
                        </td>
                        <td className="num">{c.latency_ms}</td>
                        <td className="small">{fmtDate(c.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>

          <div className="card">
            <h2>Traceability</h2>
            <dl className="kv">
              <dt>Analysis ID</dt>
              <dd className="mono small">{s.id}</dd>
              <dt>Created</dt>
              <dd>
                {fmtDate(s.createdAt)} by {s.createdBy}
              </dd>
              {s.finalizedAt && (
                <>
                  <dt>Finalized</dt>
                  <dd>
                    {fmtDate(s.finalizedAt)} by {s.finalizedBy} — <strong className="mono">{s.finalRoleName}</strong>
                  </dd>
                </>
              )}
              <dt>Versions</dt>
              <dd>
                algorithm {s.algorithmVersion} · config v{s.configVersion}
              </dd>
              {s.datasetRefs.map((d) => (
                <div key={d.id} style={{ display: "contents" }}>
                  <dt className="mono">{d.kind}</dt>
                  <dd className="small">
                    {d.fileName} · {d.rowCount.toLocaleString()} rows · extract {d.extractDate ?? "n/a"}
                  </dd>
                </div>
              ))}
              <dt>Decision trail</dt>
              <dd>
                <Link href={`/audit?entityId=${s.id}`}>Open in audit log →</Link>
              </dd>
            </dl>
          </div>
        </section>
      </div>
    </div>
  );
}
