"use client";

import { useMemo, useState } from "react";
import { Pct } from "@/components/ui";
import type { HistoricalOnlyObject } from "@/lib/engine/types";
import type { RolesPayload } from "./types";

const PAGE = 200;

export function CandidateRoles({ data, historicalOnly }: { data: RolesPayload; historicalOnly: HistoricalOnlyObject[] | null }) {
  const [q, setQ] = useState("");
  const [tcode, setTcode] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const rows = useMemo(() => {
    const s = q.trim().toUpperCase();
    return data.candidateRoles.filter((r) => (!s || r.role.includes(s)) && (!tcode || r.matchedTcodes.includes(tcode)));
  }, [data, q, tcode]);

  return (
    <div className="stack">
      <div className="row">
        <input aria-label="Search roles" placeholder="Search role…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by transaction" value={tcode} onChange={(e) => setTcode(e.target.value)}>
          <option value="">All transactions</option>
          {data.tcodeStatus.map((t) => (
            <option key={t.tcode} value={t.tcode}>
              {t.tcode} ({t.rolesFound})
            </option>
          ))}
        </select>
        <span className="small muted">
          {rows.length.toLocaleString()} role(s). Relevance = 60% transaction coverage + 25% match count + 15% historical support (configurable).
        </span>
      </div>
      <div className="card tight">
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Role</th>
                <th>Matched transactions</th>
                <th className="num">Match</th>
                <th className="num">Relevance</th>
                <th className="num">Hist. support</th>
                <th className="num">Tcodes in role</th>
                <th>AGR_1251</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.role}>
                  <td className="mono">{r.role}</td>
                  <td className="mono small">{r.matchedTcodes.join(", ")}</td>
                  <td className="num">
                    {r.matchCount} · <Pct value={r.matchPct} />
                  </td>
                  <td className="num">
                    <strong>{r.relevance}</strong>
                  </td>
                  <td className="num">{Math.round(r.historicalSupport * 100)}%</td>
                  <td className="num">{r.roleTcodeCount}</td>
                  <td>{r.inAgr1251 ? <span className="badge b-ok">✓</span> : <span className="badge b-warn">! none</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > limit && (
          <div className="empty">
            <button onClick={() => setLimit(limit + PAGE)}>Show more ({rows.length - limit} remaining)</button>
          </div>
        )}
      </div>
      {data.rolesMissingInAgr1251.length > 0 && (
        <details className="card">
          <summary>
            <strong>{data.rolesMissingInAgr1251.length}</strong> candidate role(s) in AGR_TCODES with no AGR_1251 records
          </summary>
          <p className="small muted">Usually composite roles (no own authorizations) or an incomplete AGR_1251 extract.</p>
          <div className="mono small">{data.rolesMissingInAgr1251.join(", ")}</div>
        </details>
      )}
      {historicalOnly && historicalOnly.length > 0 && (
        <details className="card">
          <summary>
            Historical-only objects (<strong>{historicalOnly.length}</strong>) — present in candidate roles but outside the USOBT_C scope, excluded from prediction
          </summary>
          <table>
            <thead>
              <tr>
                <th>Object</th>
                <th className="num">Roles</th>
                <th className="num">Records</th>
              </tr>
            </thead>
            <tbody>
              {historicalOnly.map((h) => (
                <tr key={h.object}>
                  <td className="mono">{h.object}</td>
                  <td className="num">{h.roleCount}</td>
                  <td className="num">{h.records}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
