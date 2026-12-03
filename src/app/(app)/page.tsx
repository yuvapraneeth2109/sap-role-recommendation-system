"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner, StatusBadge } from "@/components/ui";
import { useCan } from "@/components/shell";
import { DATASET_KINDS } from "@/lib/engine/types";

interface Ds {
  id: string;
  kind: string;
  status: string;
  file_name: string;
  row_count: number;
  extract_date: string | null;
  activated_at: string | null;
  quality: { warnings?: { severity: string; message: string }[] };
}
interface An {
  id: string;
  title: string;
  status: string;
  created_by: string;
  created_at: string;
  tcodes: string[];
  object_fields: number;
  decided: number;
  llm_status: string;
}

const PURPOSE: Record<string, string> = {
  AGR_TCODES: "Role ↔ transaction assignments — finds candidate roles",
  USOBT_C: "SU24 proposals — defines which objects/fields apply",
  AGR_1251: "Role authorization values — the historical evidence",
};

export default function Dashboard() {
  const [ds, setDs] = useState<Ds[] | null>(null);
  const [an, setAn] = useState<An[] | null>(null);
  const [health, setHealth] = useState<{ status: string; checks: Record<string, string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canCreate = useCan("createAnalysis");
  const canUpload = useCan("uploadData");

  useEffect(() => {
    Promise.all([api<{ datasets: Ds[] }>("/api/datasets"), api<{ analyses: An[] }>("/api/analyses"), fetch("/api/health").then((r) => r.json())])
      .then(([d, a, h]) => {
        setDs(d.datasets);
        setAn(a.analyses.slice(0, 8));
        setHealth(h);
      })
      .catch((e) => setError(errorText(e)));
  }, []);

  const active = (kind: string) => ds?.find((d) => d.kind === kind && d.status === "active");
  const ready = !!active("AGR_TCODES") && !!active("USOBT_C");

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">Retrieval-grounded role design: evidence comes from your SAP extracts; the AI only explains and chooses within it.</p>
        </div>
        {canCreate && (
          <Link className="btn primary" href="/analyses/new" aria-disabled={!ready}>
            + New analysis
          </Link>
        )}
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {health && health.status !== "ok" && (
        <Alert kind="warning">
          Setup incomplete: {Object.entries(health.checks).filter(([, v]) => v !== "ok" && !v.startsWith("configured")).map(([k, v]) => `${k}: ${v}`).join(" · ")}
        </Alert>
      )}
      {health?.checks.llm?.startsWith("not configured") && (
        <Alert kind="info">No AI provider configured. Analyses still run fully on deterministic evidence. <a href="/config#ai-provider">Add an OpenAI key</a> to enable AI explanations and AI role names.</Alert>
      )}

      <section className="grid3" aria-label="Data sources">
        {DATASET_KINDS.map((kind) => {
          const d = active(kind);
          const errs = d?.quality?.warnings?.filter((w) => w.severity === "error") ?? [];
          return (
            <div className="card" key={kind}>
              <div className="row between">
                <h2 style={{ margin: 0 }}>
                  <code>{kind}</code>
                </h2>
                {d ? <StatusBadge status="active" /> : <span className="badge b-err">✕ Missing</span>}
              </div>
              <p className="small muted" style={{ marginTop: 6 }}>
                {PURPOSE[kind]}
              </p>
              {ds === null ? (
                <Spinner />
              ) : d ? (
                <div className="small">
                  <div>
                    <strong>{d.row_count.toLocaleString()}</strong> rows · {d.file_name}
                  </div>
                  <div className="muted">Extract {d.extract_date ?? "date not given"} · loaded {fmtDate(d.activated_at)}</div>
                  {errs.map((w, i) => (
                    <div key={i} style={{ marginTop: 6 }}>
                      <Alert kind="error">{w.message}</Alert>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="small">
                  {kind === "AGR_1251" ? "Without it, only SU24 proposals can be shown (Low confidence)." : "Required before any analysis can run."}{" "}
                  {canUpload && <Link href={`/data?kind=${kind}`}>Upload →</Link>}
                </div>
              )}
            </div>
          );
        })}
      </section>

      <section className="card tight">
        <div className="row between" style={{ padding: "12px 16px" }}>
          <h2 style={{ margin: 0 }}>Recent analyses</h2>
          <Link href="/analyses">View all</Link>
        </div>
        {an === null ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : an.length === 0 ? (
          <div className="empty">No analyses yet.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Transactions</th>
                  <th>Status</th>
                  <th className="num">Reviewed</th>
                  <th>AI</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {an.map((a) => (
                  <tr key={a.id} className="clickable" onClick={() => (window.location.href = `/analyses/${a.id}`)}>
                    <td>
                      <Link href={`/analyses/${a.id}`}>{a.title}</Link>
                    </td>
                    <td className="mono small">{(a.tcodes ?? []).slice(0, 6).join(", ")}{(a.tcodes?.length ?? 0) > 6 ? " …" : ""}</td>
                    <td><StatusBadge status={a.status} /></td>
                    <td className="num">{a.decided}/{(a.object_fields ?? 0) + 1}</td>
                    <td className="small">{a.llm_status}</td>
                    <td className="small">{fmtDate(a.created_at)} · {a.created_by}</td>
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
