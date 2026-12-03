"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, errorText } from "@/lib/client/api";
import { Alert, Spinner, StatusBadge } from "@/components/ui";
import { useCan } from "@/components/shell";
import { Overview } from "@/components/analysis/overview";
import { CandidateRoles } from "@/components/analysis/roles";
import { Recommendations } from "@/components/analysis/recommendations";
import { RoleNames } from "@/components/analysis/names";
import { FinalReview } from "@/components/analysis/review";
import type { RecsPayload, RolesPayload, Summary } from "@/components/analysis/types";
import type { Decision, RoleNameSuggestion } from "@/lib/engine/types";

type Tab = "overview" | "roles" | "recs" | "names" | "review" | "export";

export default function AnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const search = useSearchParams();
  const [tab, setTab] = useState<Tab>("overview");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [recs, setRecs] = useState<RecsPayload | null>(null);
  const [roles, setRoles] = useState<RolesPayload | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [error, setError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState<string>("");
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const autoRan = useRef(false);
  const canDecide = useCan("decide");
  const canRunAi = useCan("createAnalysis");
  const canExport = useCan("export");

  const load = useCallback(async () => {
    try {
      const [s, r, c] = await Promise.all([
        api<Summary>(`/api/analyses/${id}`),
        api<RecsPayload>(`/api/analyses/${id}/recommendations`),
        api<RolesPayload>(`/api/analyses/${id}/candidate-roles`),
      ]);
      setSummary(s);
      setRecs(r);
      setRoles(c);
      setDecisions(s.decisions);
      return s;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  }, [id]);

  const runAi = useCallback(async () => {
    setAiBusy(true);
    setError(null);
    const url = `/api/analyses/${id}/llm`;
    try {
      setAiProgress("starting");
      const { batches } = await api<{ batches: number }>(url, { method: "POST", json: { phase: "start" } });
      setSummary((s) => (s ? { ...s, llm: { ...s.llm, status: "running", message: undefined } } : s));
      const clientFailures: string[] = [];
      // 3 batches in parallel; each request is short so no serverless time limit is hit
      let next = 0;
      let done = 0;
      let stop = false;
      setAiProgress(`0 of ${batches} batches`);
      await Promise.all(
        Array.from({ length: Math.min(3, batches) }, async () => {
          while (!stop && next < batches) {
            const i = next++;
            try {
              const r = await api<{ unavailable: string | null }>(url, { method: "POST", json: { phase: "batch", index: i } });
              if (r.unavailable) stop = true; // provider down / key rejected: stop, deterministic stays
            } catch (e) {
              clientFailures.push(`Batch ${i + 1}: ${errorText(e)}`); // e.g. a timed-out request — continue with the rest
            }
            done++;
            setAiProgress(`${done} of ${batches} batches`);
          }
        }),
      );
      if (batches > 0) {
        setAiProgress("validating names");
        await api(url, { method: "POST", json: { phase: "finish", clientFailures } });
      }
    } catch (e) {
      setError(`AI step: ${errorText(e)} — the deterministic analysis is unaffected.`);
    } finally {
      setAiProgress("");
      await load();
      setAiBusy(false);
    }
  }, [id, load]);

  useEffect(() => {
    load().then((s) => {
      if (s && !autoRan.current && search.get("run") === "ai" && (s.llm.status === "pending" || s.llm.status === "not_run") && canRunAi) {
        autoRan.current = true;
        window.history.replaceState(null, "", `/analyses/${id}`);
        runAi();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (error && !summary) return <Alert kind="error">{error}</Alert>;
  if (!summary || !recs || !roles)
    return (
      <div className="empty">
        <Spinner label="Loading analysis…" />
      </div>
    );

  const finalized = summary.status === "finalized";
  const readOnly = !canDecide || finalized;
  const undecided = recs.recommendations.filter((r) => !decisions[r.key]).length;
  const tabs: [Tab, string, number | null][] = [
    ["overview", "Overview", summary.summary.warnings.filter((w) => w.severity === "error").length || null],
    ["roles", "Candidate roles", summary.counts.candidateRoles],
    ["recs", "Recommendations", recs.recommendations.length],
    ["names", "Role names", summary.summary.roleNames.length],
    ["review", "Final review", undecided || null],
    ["export", "Export", null],
  ];

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>{summary.title}</h1>
          <div className="row small muted">
            <StatusBadge status={summary.status} />
            <span className="mono">{summary.summary.input.valid.join(", ")}</span>
          </div>
        </div>
        {aiBusy && <Spinner label={`AI step running — ${aiProgress}…`} />}
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <Alert kind="info">Advisory only — nothing is created or changed in SAP. Every suggestion must be accepted, edited or rejected by a Security Administrator.</Alert>

      <div className="tabs" role="tablist">
        {tabs.map(([k, label, count]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {label} {count !== null && <span className="count">{count}</span>}
          </button>
        ))}
      </div>

      {tab === "overview" && <Overview s={summary} onRunAi={runAi} aiBusy={aiBusy} aiProgress={aiProgress} canRun={canRunAi} />}
      {tab === "roles" && <CandidateRoles data={roles} historicalOnly={recs.historicalOnly} />}
      {tab === "recs" && <Recommendations recs={recs.recommendations} decisions={decisions} analysisId={id} readOnly={readOnly} onDecided={setDecisions} focusKey={focusKey} />}
      {tab === "names" && (
        <RoleNames
          analysisId={id}
          names={summary.summary.roleNames}
          decision={decisions["ROLE_NAME"]}
          namingConfigured={!summary.summary.warnings.some((w) => w.code === "NAMING_NOT_CONFIGURED")}
          readOnly={readOnly}
          onNames={(n: RoleNameSuggestion[]) => setSummary({ ...summary, summary: { ...summary.summary, roleNames: n } })}
          onDecided={setDecisions}
        />
      )}
      {tab === "review" && (
        <FinalReview
          analysisId={id}
          recs={recs.recommendations}
          decisions={decisions}
          finalized={finalized}
          readOnly={readOnly}
          onFinalized={load}
          onOpen={(k) => {
            setFocusKey(k);
            setTab("recs");
          }}
        />
      )}
      {tab === "export" && (
        <section className="card stack">
          <h2>Export</h2>
          <p className="small muted">Every export contains the input, data sources, recommendations with evidence, decisions, reviewers and version information.</p>
          {canExport ? (
            <div className="row">
              <a className="btn primary" href={`/api/analyses/${id}/export?format=pdf`}>
                PDF report
              </a>
              <a className="btn" href={`/api/analyses/${id}/export?format=xlsx`}>
                Excel workbook
              </a>
              <a className="btn" href={`/api/analyses/${id}/export?format=csv`}>
                CSV
              </a>
              <a className="btn" href={`/api/analyses/${id}/export?format=json`}>
                JSON (machine-readable)
              </a>
            </div>
          ) : (
            <Alert kind="info">Your role cannot export.</Alert>
          )}
          {!finalized && <Alert kind="warning">This analysis is not finalized yet — exports show the current, incomplete review state.</Alert>}
        </section>
      )}
    </div>
  );
}
