"use client";

import type { ReactNode } from "react";
import { displayValue, RISK_FLAG_LABELS, type AuthValue, type ConfidenceLabel, type RiskFlag } from "@/lib/engine/types";

const HIGH_RISK: RiskFlag[] = ["WILDCARD", "BROAD_RANGE", "SENSITIVE", "CONFLICTING_HISTORY"];
const MED_RISK: RiskFlag[] = ["PATTERN_WILDCARD", "EXCEEDS_SU24_PROPOSAL", "INSUFFICIENT_EVIDENCE", "NO_HISTORY", "BLANK"];

export function FlagBadge({ flag }: { flag: RiskFlag }) {
  const cls = HIGH_RISK.includes(flag) ? "b-err" : MED_RISK.includes(flag) ? "b-warn" : "b-info";
  const sym = HIGH_RISK.includes(flag) ? "▲" : MED_RISK.includes(flag) ? "●" : "i";
  return (
    <span className={`badge ${cls}`} title={flag}>
      <span aria-hidden>{sym}</span>
      {RISK_FLAG_LABELS[flag] ?? flag}
    </span>
  );
}

export function Flags({ flags }: { flags: RiskFlag[] }) {
  if (!flags.length) return <span className="muted small">none</span>;
  return (
    <span className="flags">
      {flags.map((f) => (
        <FlagBadge key={f} flag={f} />
      ))}
    </span>
  );
}

export function Confidence({ label, score }: { label: ConfidenceLabel; score?: number }) {
  const cls = label === "High" ? "b-ok" : label === "Medium" ? "b-warn" : "b-err";
  const sym = label === "High" ? "●●●" : label === "Medium" ? "●●○" : "●○○";
  return (
    <span className={`badge ${cls}`} title={`Deterministic evidence score${score !== undefined ? ` ${score}` : ""}`}>
      <span aria-hidden>{sym}</span> {label}
      {score !== undefined ? ` · ${score}` : ""}
    </span>
  );
}

export function Values({ values, suggested }: { values: AuthValue[]; suggested?: boolean }) {
  if (!values.length) return <span className="muted small">—</span>;
  return (
    <>
      {values.map((v, i) => (
        <span key={i} className={`value${suggested ? " suggested" : ""}`}>
          {displayValue(v)}
        </span>
      ))}
    </>
  );
}

export function Alert({ kind, children }: { kind: "error" | "warning" | "info" | "success"; children: ReactNode }) {
  const sym = kind === "error" ? "✕" : kind === "warning" ? "!" : kind === "success" ? "✓" : "i";
  return (
    <div className={`alert ${kind}`} role={kind === "error" ? "alert" : "status"}>
      <span className="sym" aria-hidden>
        {sym}
      </span>
      <div style={{ whiteSpace: "pre-wrap" }}>{children}</div>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="row">
      <span className="spinner" aria-hidden /> {label && <span className="muted">{label}</span>}
    </span>
  );
}

export function Pct({ value }: { value: number }) {
  return (
    <span className="nowrap">
      <span className="bar" style={{ width: Math.max(2, Math.round(value * 0.4)) }} aria-hidden /> {value}%
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    active: ["b-ok", "✓ Active"],
    finalized: ["b-ok", "✓ Finalized"],
    completed: ["b-info", "In review"],
    superseded: ["b-neutral", "Superseded"],
    loading: ["b-warn", "Loading"],
    failed: ["b-err", "✕ Failed"],
  };
  const [cls, text] = map[status] ?? ["b-neutral", status];
  return <span className={`badge ${cls}`}>{text}</span>;
}
