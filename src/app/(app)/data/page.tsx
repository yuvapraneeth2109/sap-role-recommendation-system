"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner, StatusBadge } from "@/components/ui";
import { useCan } from "@/components/shell";
import { autoMap, DATASET_COLUMNS, EXCEL_TRUNCATION_ROW_COUNTS, missingRequired } from "@/lib/engine/mapping";
import { DATASET_KINDS, type DatasetKind } from "@/lib/engine/types";
import { headersAt, isCsv, makeMapper, parsePreview, streamCsv, type Encoding, type ParsedPreview } from "@/lib/client/file-parse";

interface Warning {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
}
interface Ds {
  id: string;
  kind: DatasetKind;
  status: string;
  label: string;
  file_name: string;
  extract_date: string | null;
  system_id: string | null;
  raw_row_count: number;
  rejected_row_count: number;
  row_count: number;
  duplicate_count: number;
  quality: { stats?: Record<string, number | string>; warnings?: Warning[]; distribution?: Record<string, number> };
  uploaded_by: string;
  created_at: string;
  activated_at: string | null;
  rows_purged: boolean;
}

const CHUNK = 5000;
const PARALLEL = 3;

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const status = (e as { status?: number }).status;
      if (status && status < 500 && status !== 429) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 3 ** i));
    }
  }
  throw last;
}

function UploadPanel({ initialKind, onDone }: { initialKind: DatasetKind; onDone: () => void }) {
  const [kind, setKind] = useState<DatasetKind>(initialKind);
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState<Encoding>("utf-8");
  const [preview, setPreview] = useState<ParsedPreview | null>(null);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [extractDate, setExtractDate] = useState("");
  const [label, setLabel] = useState("");
  const [systemId, setSystemId] = useState("");
  const [merge, setMerge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; total: number | null; phase: string } | null>(null);
  const [result, setResult] = useState<{ rowCount: number; quality: Ds["quality"] } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const headers = useMemo(() => (preview ? headersAt(preview.rows, headerRow) : []), [preview, headerRow]);

  const load = useCallback(
    async (f: File, enc: Encoding, sheet?: string) => {
      setParsing(true);
      setError(null);
      setResult(null);
      try {
        const p = await parsePreview(f, enc, sheet);
        setPreview(p);
        if (!extractDate) setExtractDate(new Date(f.lastModified).toISOString().slice(0, 10));
      } catch (e) {
        setPreview(null);
        setError(errorText(e));
      } finally {
        setParsing(false);
      }
    },
    [extractDate],
  );

  // Header row auto-detection whenever the file or the table changes: the first of 10 rows mapping the most columns.
  useEffect(() => {
    if (!preview) return;
    let best = 0;
    let bestScore = -1;
    for (let i = 0; i < Math.min(10, preview.rows.length); i++) {
      const m = autoMap(kind, headersAt(preview.rows, i));
      const score = DATASET_COLUMNS[kind].filter((c) => m[c.key]).length;
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    setHeaderRow(best);
  }, [preview, kind]);

  useEffect(() => {
    if (preview) setMapping(autoMap(kind, headersAt(preview.rows, headerRow)));
  }, [preview, kind, headerRow]);

  const mapper = useMemo(() => (preview ? makeMapper(kind, headers, mapping) : null), [preview, kind, headers, mapping]);
  const previewRows = useMemo(() => {
    if (!preview || !mapper) return [];
    return preview.rows.slice(headerRow + 1, headerRow + 16).map((r) => mapper.map(r)).filter((r): r is string[] => !!r);
  }, [preview, mapper, headerRow]);

  const checks = useMemo(() => {
    if (!preview || !mapper) return null;
    const rows = preview.rows.slice(headerRow + 1);
    let missing = 0;
    let singleDigitActvt = 0;
    const cols = DATASET_COLUMNS[kind];
    const fieldIdx = cols.findIndex((c) => c.key === "field");
    const lowIdx = cols.findIndex((c) => c.key === "low");
    let dataRows = 0;
    for (const r of rows) {
      const m = mapper.map(r);
      if (!m) continue;
      dataRows++;
      if (mapper.missingRequired(m)) missing++;
      if (fieldIdx >= 0 && m[fieldIdx].trim().toUpperCase() === "ACTVT" && /^[0-9]$/.test(m[lowIdx]?.trim() ?? "")) singleDigitActvt++;
    }
    return { dataRows, missing, singleDigitActvt, sampled: !preview.allRowsLoaded };
  }, [preview, mapper, headerRow, kind]);

  const missingReq = missingRequired(kind, mapping);

  async function upload() {
    if (!file || !preview || !mapper) return;
    setError(null);
    setResult(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let datasetId: string | null = null;
    try {
      const { id } = await api<{ id: string }>("/api/datasets", {
        method: "POST",
        json: { kind, label: label || file.name, fileName: file.name, extractDate: extractDate || null, systemId: systemId || null, mapping },
      });
      datasetId = id;
      let fileRowCount = 0;
      let clientRejected = 0;
      const rejectedSamples: { row: number; reason: string }[] = [];
      let sent = 0;
      const total = preview.allRowsLoaded ? preview.rows.length - headerRow - 1 : null;
      setProgress({ sent: 0, total, phase: "Uploading" });

      const sendRows = async (raw: string[][]) => {
        const good: string[][] = [];
        for (const r of raw) {
          const m = mapper.map(r);
          if (!m) continue;
          fileRowCount++;
          const miss = mapper.missingRequired(m);
          if (miss) {
            clientRejected++;
            if (rejectedSamples.length < 50) rejectedSamples.push({ row: fileRowCount + headerRow + 1, reason: miss });
            continue;
          }
          good.push(m);
        }
        const chunks: string[][][] = [];
        for (let i = 0; i < good.length; i += CHUNK) chunks.push(good.slice(i, i + CHUNK));
        const queue = [...chunks];
        await Promise.all(
          Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
            while (queue.length) {
              if (ctrl.signal.aborted) throw new Error("Upload cancelled");
              const c = queue.shift()!;
              await withRetry(() => api(`/api/datasets/${id}/rows`, { method: "POST", json: { rows: c }, signal: ctrl.signal }));
              sent += c.length;
              setProgress({ sent, total, phase: "Uploading" });
            }
          }),
        );
      };

      if (preview.allRowsLoaded) {
        const rows = preview.rows.slice(headerRow + 1);
        for (let i = 0; i < rows.length; i += CHUNK * PARALLEL * 2) await sendRows(rows.slice(i, i + CHUNK * PARALLEL * 2));
      } else {
        await streamCsv(file, encoding, headerRow, sendRows, ctrl.signal);
      }
      setProgress({ sent, total: sent, phase: "Checking data quality and activating snapshot" });
      const res = await withRetry(() =>
        api<{ rowCount: number; quality: Ds["quality"] }>(`/api/datasets/${id}/finalize`, { method: "POST", json: { fileRowCount, clientRejected, rejectedSamples, mergeWithActive: merge } }),
      );
      setResult(res);
      setProgress(null);
      onDone();
    } catch (e) {
      setProgress(null);
      setError(errorText(e));
      if (datasetId) await api(`/api/datasets/${datasetId}/abort`, { method: "POST" }).catch(() => {});
      onDone();
    }
  }

  return (
    <section className="card stack" aria-label="Upload a dataset">
      <h2>Upload a data extract</h2>
      <div className="grid4">
        <div className="field">
          <label htmlFor="kind">Table</label>
          <select id="kind" value={kind} onChange={(e) => setKind(e.target.value as DatasetKind)} disabled={!!progress}>
            {DATASET_KINDS.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="file">File (.csv, .txt, .xlsx)</label>
          <input
            id="file"
            type="file"
            accept=".csv,.txt,.tsv,.xlsx,.xlsm,.xls"
            disabled={!!progress}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              setLabel(f?.name ?? "");
              setExtractDate("");
              if (f) load(f, encoding);
            }}
          />
        </div>
        {file && isCsv(file) && (
          <div className="field">
            <label htmlFor="enc">Encoding</label>
            <select
              id="enc"
              value={encoding}
              onChange={(e) => {
                const v = e.target.value as Encoding;
                setEncoding(v);
                if (file) load(file, v);
              }}
            >
              <option value="utf-8">UTF-8</option>
              <option value="utf-16le">UTF-16 LE (SAP “unconverted”)</option>
              <option value="windows-1252">Windows-1252</option>
            </select>
          </div>
        )}
        {preview?.sheets && preview.sheets.length > 1 && (
          <div className="field">
            <label htmlFor="sheet">Sheet</label>
            <select id="sheet" value={preview.sheet} onChange={(e) => file && load(file, encoding, e.target.value)}>
              {preview.sheets.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      {parsing && <Spinner label="Reading file…" />}
      {error && <Alert kind="error">{error}</Alert>}

      {preview && (
        <>
          <div className="grid4">
            <div className="field">
              <label htmlFor="hr">Header row</label>
              <select id="hr" value={headerRow} onChange={(e) => setHeaderRow(Number(e.target.value))}>
                {preview.rows.slice(0, 10).map((r, i) => (
                  <option key={i} value={i}>
                    Row {i + 1}: {r.slice(0, 3).join(" | ").slice(0, 40)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ed">Extract date</label>
              <input id="ed" type="date" value={extractDate} onChange={(e) => setExtractDate(e.target.value)} />
              <div className="help">Used for freshness warnings.</div>
            </div>
            <div className="field">
              <label htmlFor="lb">Label</label>
              <input id="lb" value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="sys">System / client (optional)</label>
              <input id="sys" value={systemId} placeholder="e.g. PRD/100" onChange={(e) => setSystemId(e.target.value)} />
            </div>
          </div>

          <h3>Column mapping</h3>
          <div className="grid3">
            {DATASET_COLUMNS[kind].map((c) => (
              <div className="field" key={c.key}>
                <label htmlFor={`m-${c.key}`}>
                  {c.label} {c.required ? <span aria-label="required">*</span> : <span className="muted">(optional)</span>}
                </label>
                <select id={`m-${c.key}`} value={mapping[c.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [c.key]: e.target.value || null })}>
                  <option value="">— not mapped —</option>
                  {headers.map((h) => (
                    <option key={h}>{h}</option>
                  ))}
                </select>
                <div className="help">{c.help}</div>
              </div>
            ))}
          </div>
          {missingReq.length > 0 && <Alert kind="error">Map the required columns: {missingReq.join(", ")}</Alert>}

          <h3>Validation preview</h3>
          {checks && (
            <div className="stack">
              {checks.missing > 0 && <Alert kind="warning">{checks.missing} row(s){checks.sampled ? " in the first rows" : ""} are missing required values and will be rejected.</Alert>}
              {checks.singleDigitActvt > 0 && (
                <Alert kind="error">{checks.singleDigitActvt} ACTVT value(s) have a single digit (e.g. “1” instead of “01”). Excel removed leading zeros — export the table as text/CSV instead.</Alert>
              )}
              {!checks.sampled && EXCEL_TRUNCATION_ROW_COUNTS.includes(checks.dataRows) && (
                <Alert kind="error">
                  This file has exactly {checks.dataRows.toLocaleString()} data rows — the Excel row limit. The extract is almost certainly truncated. Re-extract the full table as CSV.
                </Alert>
              )}
              {!checks.sampled && <div className="small muted">{checks.dataRows.toLocaleString()} data rows detected.</div>}
            </div>
          )}
          <div className="tablewrap card tight" style={{ maxHeight: 320 }}>
            <table>
              <thead>
                <tr>
                  {DATASET_COLUMNS[kind].map((c) => (
                    <th key={c.key}>{c.key.toUpperCase()}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map((r, i) => (
                  <tr key={i}>
                    {r.map((v, j) => (
                      <td key={j} className="mono">
                        {v === "" ? <span className="muted">(blank)</span> : v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {progress ? (
            <div className="stack">
              <div className="row between small">
                <span>
                  {progress.phase}… {progress.sent.toLocaleString()}
                  {progress.total ? ` / ${progress.total.toLocaleString()}` : ""} rows
                </span>
                <button className="sm danger" onClick={() => abortRef.current?.abort()}>
                  Cancel
                </button>
              </div>
              <div className="progress" role="progressbar" aria-valuenow={progress.total ? Math.round((100 * progress.sent) / progress.total) : undefined}>
                <div style={{ width: progress.total ? `${Math.min(100, (100 * progress.sent) / progress.total)}%` : "50%" }} />
              </div>
            </div>
          ) : (
            <div className="stack">
              <label className="check">
                <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} />
                <span>
                  <strong>Add to the current {kind} snapshot</strong> — tick this for the 2nd, 3rd… file when SAP exported the table in several parts (e.g. A–F, G–Z). Leave it
                  unticked for a complete new extract.
                </span>
              </label>
              <div className="row">
                <button className="primary" disabled={missingReq.length > 0 || !file} onClick={upload}>
                  {merge ? `Import and add to current ${kind} snapshot` : `Import and activate as new ${kind} snapshot`}
                </button>
                <span className="small muted">{merge ? "Rows are combined; exact duplicates are skipped." : `The previous active ${kind} snapshot will be replaced.`}</span>
              </div>
            </div>
          )}
        </>
      )}
      {result && (
        <Alert kind={result.quality.warnings?.some((w) => w.severity === "error") ? "warning" : "success"}>
          Imported {result.rowCount.toLocaleString()} unique rows.{" "}
          {result.quality.warnings?.length ? "\n" + result.quality.warnings.map((w) => `• [${w.severity}] ${w.message}`).join("\n") : "No data-quality issues found."}
        </Alert>
      )}
    </section>
  );
}

function DataPage() {
  const params = useSearchParams();
  const initial = (DATASET_KINDS as string[]).includes(params.get("kind") ?? "") ? (params.get("kind") as DatasetKind) : "AGR_TCODES";
  const [list, setList] = useState<Ds[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canUpload = useCan("uploadData");
  const refresh = useCallback(() => {
    api<{ datasets: Ds[] }>("/api/datasets")
      .then((d) => setList(d.datasets))
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(refresh, [refresh]);

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Data sources</h1>
          <p className="muted">Snapshots of AGR_TCODES, USOBT_C and AGR_1251. Each analysis records exactly which snapshot it used.</p>
        </div>
      </div>
      <Alert kind="info">
        Extract tip: in SE16N, download tables as <strong>CSV/text</strong>, not .xls — legacy Excel stops at 65,536 rows and strips leading zeros from values such as ACTVT “01”. If a table
        is too big for one file, export it in parts (e.g. by NAME/AGR_NAME range) and upload the parts one after another with <strong>“Add to the current snapshot”</strong>.
      </Alert>
      {canUpload ? <UploadPanel initialKind={initial} onDone={refresh} /> : <Alert kind="info">Only Security Administrators can upload data.</Alert>}
      {error && <Alert kind="error">{error}</Alert>}
      <section className="card tight">
        <div style={{ padding: "12px 16px" }}>
          <h2 style={{ margin: 0 }}>Snapshots</h2>
        </div>
        {list === null ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : list.length === 0 ? (
          <div className="empty">No data uploaded yet.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Table</th>
                  <th>Status</th>
                  <th>File / label</th>
                  <th className="num">Unique rows</th>
                  <th className="num">Duplicates</th>
                  <th className="num">Rejected</th>
                  <th>Extract date</th>
                  <th>Loaded</th>
                  <th>Quality</th>
                </tr>
              </thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td className="mono">{d.kind}</td>
                    <td>
                      <StatusBadge status={d.status} />
                      {d.rows_purged && <div className="small muted">rows purged</div>}
                    </td>
                    <td>
                      <div>{d.label}</div>
                      <div className="small muted">
                        {d.file_name}
                        {d.system_id ? ` · ${d.system_id}` : ""}
                      </div>
                    </td>
                    <td className="num">{d.row_count.toLocaleString()}</td>
                    <td className="num">{d.duplicate_count.toLocaleString()}</td>
                    <td className="num">{d.rejected_row_count.toLocaleString()}</td>
                    <td className="small">{d.extract_date ?? "—"}</td>
                    <td className="small">
                      {fmtDate(d.activated_at ?? d.created_at)}
                      <div className="muted">{d.uploaded_by}</div>
                    </td>
                    <td style={{ minWidth: 280 }}>
                      {d.quality?.stats && (
                        <div className="small muted">
                          {Object.entries(d.quality.stats)
                            .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
                            .join(" · ")}
                        </div>
                      )}
                      {(d.quality?.warnings ?? []).map((w, i) => (
                        <div key={i} className="small" style={{ marginTop: 4 }}>
                          <span className={`badge ${w.severity === "error" ? "b-err" : w.severity === "warning" ? "b-warn" : "b-info"}`}>
                            {w.severity === "error" ? "✕" : w.severity === "warning" ? "!" : "i"} {w.code}
                          </span>{" "}
                          {w.message}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DataPage />
    </Suspense>
  );
}
