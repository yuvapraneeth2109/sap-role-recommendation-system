"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner } from "@/components/ui";

interface Entry {
  id: number;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  details: Record<string, unknown>;
}

function AuditView() {
  const params = useSearchParams();
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [entityId, setEntityId] = useState(params.get("entityId") ?? "");
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (before?: number) => {
      const qs = new URLSearchParams();
      if (actor) qs.set("actor", actor);
      if (action) qs.set("action", action);
      if (entityId) qs.set("entityId", entityId);
      if (before) qs.set("before", String(before));
      api<{ entries: Entry[] }>(`/api/audit?${qs}`)
        .then((d) => setRows((prev) => (before && prev ? [...prev, ...d.entries] : d.entries)))
        .catch((e) => setError(errorText(e)));
    },
    [actor, action, entityId],
  );
  useEffect(() => {
    const t = setTimeout(() => load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Audit log</h1>
          <p className="muted">Append-only record of logins, uploads, analyses, AI runs, decisions, configuration and user changes.</p>
        </div>
        <div className="row">
          <input aria-label="Actor" placeholder="User" value={actor} onChange={(e) => setActor(e.target.value)} />
          <select aria-label="Action" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {["auth", "dataset", "analysis", "decision", "config", "user", "retention"].map((a) => (
              <option key={a} value={a}>
                {a}.*
              </option>
            ))}
          </select>
          <input aria-label="Entity ID" placeholder="Entity ID" value={entityId} onChange={(e) => setEntityId(e.target.value)} className="mono" />
        </div>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="card tight">
        {rows === null ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>User</th>
                  <th>Action</th>
                  <th>Entity</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="small nowrap">{fmtDate(r.at)}</td>
                    <td>{r.actor}</td>
                    <td className="mono small">{r.action}</td>
                    <td className="small">
                      {r.entity}
                      <div className="mono muted">{r.entity_id?.slice(0, 36)}</div>
                    </td>
                    <td>
                      <details>
                        <summary className="small mono">{JSON.stringify(r.details).slice(0, 90)}</summary>
                        <pre className="small" style={{ whiteSpace: "pre-wrap", maxWidth: 640 }}>
                          {JSON.stringify(r.details, null, 2)}
                        </pre>
                      </details>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="empty">
                      No entries.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {rows && rows.length > 0 && rows.length % 200 === 0 && (
          <div className="empty">
            <button onClick={() => load(rows[rows.length - 1].id)}>Load older</button>
          </div>
        )}
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <AuditView />
    </Suspense>
  );
}
