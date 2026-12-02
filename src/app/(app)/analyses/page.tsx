"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner, StatusBadge } from "@/components/ui";

interface Row {
  id: string;
  title: string;
  status: string;
  created_by: string;
  created_at: string;
  finalized_by: string | null;
  final_role_name: string | null;
  llm_status: string;
  tcodes: string[];
  candidate_roles: number;
  object_fields: number;
  decided: number;
}

export default function History() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ analyses: Row[] }>(`/api/analyses?q=${encodeURIComponent(q)}`)
        .then((d) => setRows(d.analyses))
        .catch((e) => setError(errorText(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Analysis history</h1>
          <p className="muted">Analyses are immutable; decisions are append-only and fully audited.</p>
        </div>
        <input aria-label="Search" placeholder="Search title, user or tcode" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="card tight">
        {rows === null ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : rows.length === 0 ? (
          <div className="empty">No analyses found.</div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Transactions</th>
                  <th>Status</th>
                  <th className="num">Roles</th>
                  <th className="num">Reviewed</th>
                  <th>AI</th>
                  <th>Role name</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/analyses/${a.id}`}>{a.title}</Link>
                    </td>
                    <td className="mono small">
                      {(a.tcodes ?? []).slice(0, 8).join(", ")}
                      {(a.tcodes?.length ?? 0) > 8 ? " …" : ""}
                    </td>
                    <td>
                      <StatusBadge status={a.status} />
                    </td>
                    <td className="num">{a.candidate_roles?.toLocaleString()}</td>
                    <td className="num">
                      {a.decided}/{(a.object_fields ?? 0) + 1}
                    </td>
                    <td className="small">{a.llm_status}</td>
                    <td className="mono small">{a.final_role_name ?? "—"}</td>
                    <td className="small">
                      {fmtDate(a.created_at)}
                      <div className="muted">{a.created_by}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
