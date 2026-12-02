"use client";

import { useMemo, useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { Alert } from "@/components/ui";
import { useCan } from "@/components/shell";
import { parseTcodeInput } from "@/lib/engine/normalize";
import { parsePreview } from "@/lib/client/file-parse";

export default function NewAnalysis() {
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = useCan("createAnalysis");
  const parsed = useMemo(() => parseTcodeInput(text), [text]);

  async function fromFile(f: File) {
    setError(null);
    try {
      const p = await parsePreview(f, "utf-8");
      const rows = p.allRowsLoaded ? p.rows : (await f.text()).split(/\r?\n/).map((l) => l.split(/[,;\t]/));
      const first = rows.map((r) => (r[0] ?? "").trim()).filter(Boolean);
      // drop a header cell such as "TCODE" / "Transaction"
      if (first.length && /^(t-?code|tcode|transaction|transaction code|name)$/i.test(first[0])) first.shift();
      setText((t) => (t.trim() ? t.trim() + "\n" : "") + first.join("\n"));
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>("/api/analyses", { method: "POST", json: { transactions: text, title } });
      window.location.href = `/analyses/${id}?run=ai`;
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  if (!canCreate) return <Alert kind="info">Only Security Administrators can create analyses.</Alert>;

  return (
    <div className="stack" style={{ maxWidth: 980 }}>
      <div className="pagehead">
        <div>
          <h1>New analysis</h1>
          <p className="muted">Enter the transaction codes the new role needs. Roles that contain any of them are used as evidence — they do not need to contain all of them.</p>
        </div>
      </div>
      <div className="split">
        <section className="card stack">
          <div className="field">
            <label htmlFor="title">Title (optional)</label>
            <input id="title" style={{ width: "100%" }} value={title} maxLength={120} placeholder="e.g. AP clerk – invoice posting" onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="tc">Transaction codes</label>
            <textarea id="tc" rows={14} value={text} placeholder={"FB60\nFB03\nFBL1N\nMIRO"} onChange={(e) => setText(e.target.value)} />
            <div className="help">One per line, or separated by commas, semicolons or tabs. Case and spaces are normalized; duplicates are removed.</div>
          </div>
          <div className="field">
            <label htmlFor="tf">…or load from a file (first column)</label>
            <input id="tf" type="file" accept=".txt,.csv,.xlsx,.xls" onChange={(e) => e.target.files?.[0] && fromFile(e.target.files[0])} />
          </div>
          {error && <Alert kind="error">{error}</Alert>}
          <div className="row">
            <button className="primary" disabled={busy || parsed.valid.length === 0} onClick={run}>
              {busy ? "Analysing…" : `Analyse ${parsed.valid.length} transaction${parsed.valid.length === 1 ? "" : "s"}`}
            </button>
            <span className="small muted">Deterministic evidence first; the AI step runs automatically afterwards.</span>
          </div>
        </section>
        <section className="card stack" aria-live="polite">
          <h2>Validated input</h2>
          <div className="small">
            <strong>{parsed.valid.length}</strong> valid · <strong>{parsed.rejected.length}</strong> rejected · <strong>{parsed.duplicatesRemoved}</strong> duplicates removed
          </div>
          <div>
            {parsed.valid.map((t) => (
              <span key={t} className="value">
                {t}
              </span>
            ))}
          </div>
          {parsed.rejected.length > 0 && (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Rejected entry</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.rejected.map((r, i) => (
                    <tr key={i}>
                      <td className="mono">{r.input}</td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
