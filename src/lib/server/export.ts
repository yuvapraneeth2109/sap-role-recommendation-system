import "server-only";
import * as XLSX from "@e965/xlsx";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { displayValue, EXPORT_SCHEMA_VERSION, RISK_FLAG_LABELS, type AuthValue, type Decision } from "../engine/types";
import type { AnalysisRecord } from "./analysis";

// Export service (spec §10). The JSON schema is versioned and stable for future SAP integration.

const ts = (s: unknown) => (s ? String(s).replace("T", " ").replace(/\.\d+Z$/, " UTC").replace(/Z$/, " UTC") : "");
const fmt = (vs: AuthValue[] | null | undefined) => (vs && vs.length ? vs.map(displayValue).join("; ") : "");

export function buildExportModel(a: AnalysisRecord, decisions: Record<string, Decision>, generatedBy: string) {
  const r = a.result;
  const nameDecision = decisions["ROLE_NAME"];
  return {
    schema: EXPORT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    generatedBy,
    advisoryNotice: "Advisory output only. No role was created or changed in SAP. Every item requires Security Administrator approval.",
    analysis: {
      id: a.id,
      title: a.title,
      status: a.status,
      createdBy: a.created_by,
      createdAt: a.created_at,
      finalizedBy: a.finalized_by,
      finalizedAt: a.finalized_at,
      inputTransactions: r.input.valid,
      rejectedInputs: r.input.rejected,
      duplicatesRemoved: r.input.duplicatesRemoved,
      algorithmVersion: a.algorithm_version,
      configVersion: a.config_version,
      executionMs: a.duration_ms,
      llm: { status: a.llm.status, provider: a.llm.provider ?? null, model: a.llm.model ?? null, promptVersion: a.llm.promptVersion ?? null, message: a.llm.message ?? null },
    },
    sources: a.dataset_refs,
    warnings: r.warnings,
    transactionStatus: r.tcodeStatus,
    candidateRoles: r.candidateRoles.map((c) => ({
      role: c.role,
      matchedTransactions: c.matchedTcodes,
      matchPct: c.matchPct,
      relevanceScore: c.relevance,
      historicalSupport: c.historicalSupport,
      roleTransactionCount: c.roleTcodeCount,
      hasAgr1251Records: c.inAgr1251,
    })),
    authorizations: r.recommendations.map((rec) => {
      const d = decisions[rec.key];
      return {
        object: rec.object,
        field: rec.field,
        transactions: rec.tcodes,
        su24Proposals: rec.proposals,
        eligibleRoles: rec.eligibleRoleCount,
        rolesWithValues: rec.relevantRoleCount,
        historicalValues: rec.values.map((v) => ({
          low: v.low,
          high: v.high,
          records: v.records,
          roleCount: v.roleCount,
          roleCoveragePct: v.roleCoveragePct,
          consistencyPct: v.consistencyPct,
          transactionCoveragePct: v.tcodeCoveragePct,
          supportingTransactions: v.tcodes,
          inSu24Proposal: v.inProposal,
          evidenceScore: v.evidenceScore,
          confidence: v.confidence,
          riskFlags: v.flags,
          supportingRoles: v.roles,
        })),
        applicationSuggestion: rec.deterministic,
        aiSuggestion: rec.llm ?? null,
        aiValidationFailures: rec.llmRejected ?? [],
        decision: d
          ? { action: d.action, finalValues: d.action === "reject" ? [] : d.values, comment: d.comment, wildcardAcknowledged: d.wildcardAcknowledged, reviewer: d.reviewer, decidedAt: d.decidedAt }
          : null,
      };
    }),
    historicalOnlyObjects: r.historicalOnly,
    rolesMissingInAgr1251: r.rolesMissingInAgr1251,
    roleNames: {
      suggestions: r.roleNames,
      selected: nameDecision ? { name: nameDecision.roleName, action: nameDecision.action, reviewer: nameDecision.reviewer, decidedAt: nameDecision.decidedAt, comment: nameDecision.comment } : null,
    },
  };
}

type Model = ReturnType<typeof buildExportModel>;

function recRows(m: Model) {
  return m.authorizations.map((x) => ({
    Object: x.object,
    Field: x.field,
    Transactions: x.transactions.join(", "),
    "SU24 proposal": fmt(x.su24Proposals),
    "Application suggestion": fmt(x.applicationSuggestion.suggested),
    Type: x.applicationSuggestion.type,
    "Evidence score": x.applicationSuggestion.evidenceScore,
    Confidence: x.applicationSuggestion.confidence,
    "AI suggestion": x.aiSuggestion ? fmt(x.aiSuggestion.suggested) : "",
    "AI reason": x.aiSuggestion?.reason ?? "",
    "Risk flags": [...new Set([...x.applicationSuggestion.flags, ...(x.aiSuggestion?.riskFlags ?? [])])].join(", "),
    Reason: x.applicationSuggestion.reason,
    Decision: x.decision?.action ?? "undecided",
    "Final values": x.decision ? fmt(x.decision.finalValues) : "",
    Reviewer: x.decision?.reviewer ?? "",
    "Decided at": x.decision?.decidedAt ? String(x.decision.decidedAt) : "",
    Comment: x.decision?.comment ?? "",
  }));
}

export function toCsv(m: Model): string {
  const rows = recRows(m);
  const headers = Object.keys(rows[0] ?? { Object: "" });
  const esc = (v: unknown) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection guard
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [headers.join(","), ...rows.map((r) => headers.map((h) => esc((r as Record<string, unknown>)[h])).join(","))].join("\r\n");
}

export function toXlsx(m: Model): Buffer {
  const wb = XLSX.utils.book_new();
  const a = m.analysis;
  const summary = [
    ["SAP Role Recommendation — Analysis export"],
    [m.advisoryNotice],
    [],
    ["Analysis ID", a.id],
    ["Title", a.title],
    ["Status", a.status],
    ["Created by", a.createdBy],
    ["Created at", String(a.createdAt)],
    ["Finalized by", a.finalizedBy ?? ""],
    ["Input transactions", a.inputTransactions.join(", ")],
    ["Rejected inputs", a.rejectedInputs.map((x) => `${x.input} (${x.reason})`).join("; ")],
    ["Algorithm version", a.algorithmVersion],
    ["Config version", a.configVersion],
    ["Execution (ms)", a.executionMs],
    ["LLM", `${a.llm.status} ${a.llm.provider ?? ""} ${a.llm.model ?? ""} ${a.llm.promptVersion ?? ""}`.trim()],
    ["Export schema", m.schema],
    [],
    ["Data sources"],
    ["Kind", "Label", "File", "Extract date", "Rows", "Dataset ID"],
    ...m.sources.map((s) => [s.kind, s.label, s.fileName, s.extractDate ?? "", s.rowCount, s.id]),
    [],
    ["Selected role name", m.roleNames.selected?.name ?? "(none)"],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(recRows(m)), "Recommendations");
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      m.authorizations.flatMap((x) =>
        x.historicalValues.map((v) => ({
          Object: x.object,
          Field: x.field,
          Low: v.low,
          High: v.high,
          Records: v.records,
          Roles: v.roleCount,
          "Role coverage %": v.roleCoveragePct,
          "Consistency %": v.consistencyPct,
          "Transaction coverage %": v.transactionCoveragePct,
          "In SU24 proposal": v.inSu24Proposal ? "yes" : "no",
          "Evidence score": v.evidenceScore,
          Confidence: v.confidence,
          "Risk flags": v.riskFlags.join(", "),
          "Supporting transactions": v.supportingTransactions.join(", "),
          "Supporting roles": v.supportingRoles.slice(0, 50).join(", ") + (v.supportingRoles.length > 50 ? ` … (+${v.supportingRoles.length - 50})` : ""),
        })),
      ),
    ),
    "Evidence",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      m.candidateRoles.map((c) => ({
        Role: c.role,
        "Matched transactions": c.matchedTransactions.join(", "),
        "Match %": c.matchPct,
        Relevance: c.relevanceScore,
        "Historical support": c.historicalSupport,
        "Transactions in role": c.roleTransactionCount,
        "Has AGR_1251": c.hasAgr1251Records ? "yes" : "no",
      })),
    ),
    "Candidate roles",
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      m.roleNames.suggestions.map((n) => ({
        Source: n.source,
        Name: n.name,
        Compliant: n.validation.compliant ? "yes" : "no",
        Provisional: n.validation.provisional ? "yes" : "no",
        Issues: n.validation.issues.join("; "),
        Explanation: n.explanation,
      })),
    ),
    "Role names",
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(m.warnings.map((w) => ({ Severity: w.severity, Code: w.code, Message: w.message }))), "Warnings");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

// ---------------------------------------------------------------------------
// PDF (pdf-lib, standard fonts — WinAnsi only)
// ---------------------------------------------------------------------------

const safe = (s: string) => s.replace(/[^\n\x20-\x7E\xA0-\xFF–—‘’“”•…]/g, "?");

class PdfWriter {
  doc!: PDFDocument;
  page!: PDFPage;
  font!: PDFFont;
  bold!: PDFFont;
  y = 0;
  readonly W = 841.89;
  readonly H = 595.28;
  readonly M = 36;
  pageNo = 0;
  footer = "";

  static async create(footer: string) {
    const w = new PdfWriter();
    w.doc = await PDFDocument.create();
    w.font = await w.doc.embedFont(StandardFonts.Helvetica);
    w.bold = await w.doc.embedFont(StandardFonts.HelveticaBold);
    w.footer = footer;
    w.newPage();
    return w;
  }

  newPage() {
    this.page = this.doc.addPage([this.W, this.H]);
    this.pageNo++;
    this.y = this.H - this.M;
    this.page.drawText(safe(`${this.footer}   |   Page ${this.pageNo}`), { x: this.M, y: 18, size: 7, font: this.font, color: rgb(0.4, 0.4, 0.45) });
  }

  ensure(h: number) {
    if (this.y - h < this.M) this.newPage();
  }

  wrap(text: string, width: number, size: number, font = this.font): string[] {
    const lines: string[] = [];
    for (const para of safe(text).split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/)) {
        const tryLine = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(tryLine, size) <= width) line = tryLine;
        else {
          if (line) lines.push(line);
          let w = word;
          while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
            let cut = w.length - 1;
            while (cut > 1 && font.widthOfTextAtSize(w.slice(0, cut), size) > width) cut--;
            lines.push(w.slice(0, cut));
            w = w.slice(cut);
          }
          line = w;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  heading(text: string, size = 13) {
    this.ensure(size + 14);
    this.y -= size + 4;
    this.page.drawText(safe(text), { x: this.M, y: this.y, size, font: this.bold, color: rgb(0.08, 0.2, 0.36) });
    this.y -= 8;
  }

  para(text: string, size = 9) {
    const lines = this.wrap(text, this.W - 2 * this.M, size);
    for (const l of lines) {
      this.ensure(size + 3);
      this.y -= size + 3;
      this.page.drawText(l, { x: this.M, y: this.y, size, font: this.font });
    }
    this.y -= 4;
  }

  table(headers: string[], widths: number[], rows: string[][], size = 7.5) {
    const total = widths.reduce((a, b) => a + b, 0);
    const scale = (this.W - 2 * this.M) / total;
    const cols = widths.map((w) => w * scale);
    const drawRow = (cells: string[], bold: boolean, shade: boolean) => {
      const f = bold ? this.bold : this.font;
      const wrapped = cells.map((c, i) => this.wrap(c ?? "", cols[i] - 6, size, f).slice(0, 14));
      const h = Math.max(...wrapped.map((w) => w.length)) * (size + 2) + 6;
      if (this.y - h < this.M) {
        this.newPage();
        if (!bold) drawRow(headers, true, true);
      }
      if (shade) this.page.drawRectangle({ x: this.M, y: this.y - h, width: this.W - 2 * this.M, height: h, color: bold ? rgb(0.86, 0.9, 0.95) : rgb(0.97, 0.97, 0.98) });
      let x = this.M;
      wrapped.forEach((lines, i) => {
        lines.forEach((l, j) => this.page.drawText(l, { x: x + 3, y: this.y - 3 - (j + 1) * (size + 2) + 2, size, font: f }));
        x += cols[i];
      });
      this.page.drawLine({ start: { x: this.M, y: this.y - h }, end: { x: this.W - this.M, y: this.y - h }, thickness: 0.3, color: rgb(0.75, 0.78, 0.82) });
      this.y -= h;
    };
    drawRow(headers, true, true);
    rows.forEach((r, i) => drawRow(r, false, i % 2 === 1));
    this.y -= 8;
  }
}

export async function toPdf(m: Model): Promise<Uint8Array> {
  const a = m.analysis;
  const w = await PdfWriter.create(`SAP Role Recommendation | Analysis ${a.id} | ${m.schema} | generated ${ts(m.generatedAt)} by ${m.generatedBy}`);
  w.heading("SAP Role Recommendation — Analysis Report", 16);
  w.para(m.advisoryNotice);
  w.table(
    ["Item", "Value"],
    [1, 4],
    [
      ["Title", a.title],
      ["Status", a.status + (a.finalizedBy ? ` (finalized by ${a.finalizedBy} at ${ts(a.finalizedAt)})` : "")],
      ["Created", `${ts(a.createdAt)} by ${a.createdBy}`],
      ["Input transactions", a.inputTransactions.join(", ")],
      ["Rejected inputs", a.rejectedInputs.map((x) => `${x.input}: ${x.reason}`).join("; ") || "none"],
      ["Versions", `algorithm ${a.algorithmVersion}, config v${a.configVersion}, export ${m.schema}`],
      ["AI step", `${a.llm.status}${a.llm.provider ? ` — ${a.llm.provider} ${a.llm.model} (${a.llm.promptVersion})` : ""}${a.llm.message ? ` — ${a.llm.message}` : ""}`],
      ["Data sources", m.sources.map((s) => `${s.kind}: ${s.fileName} (${s.rowCount} rows, extract ${s.extractDate ?? "n/a"}, id ${s.id})`).join("\n")],
      ["Selected role name", m.roleNames.selected?.name ?? "(not selected)"],
    ],
    8,
  );
  if (m.warnings.length) {
    w.heading("Warnings");
    w.table(["Severity", "Message"], [1, 8], m.warnings.map((x) => [x.severity.toUpperCase(), x.message]));
  }
  w.heading("Authorization recommendations");
  w.table(
    ["Object / Field", "Transactions", "SU24 proposal", "Suggested (app)", "Conf.", "AI suggestion", "Risk flags", "Decision / final", "Reviewer"],
    [1.5, 1.2, 1.1, 1.4, 0.7, 1.4, 1.5, 1.4, 1.1],
    m.authorizations.map((x) => [
      `${x.object} / ${x.field}`,
      x.transactions.join(", "),
      fmt(x.su24Proposals),
      fmt(x.applicationSuggestion.suggested) || "(manual)",
      `${x.applicationSuggestion.confidence} ${x.applicationSuggestion.evidenceScore}`,
      x.aiSuggestion ? `${fmt(x.aiSuggestion.suggested)} — ${x.aiSuggestion.reason}` : "",
      [...new Set([...x.applicationSuggestion.flags, ...(x.aiSuggestion?.riskFlags ?? [])])].map((f) => RISK_FLAG_LABELS[f] ?? f).join(", "),
      x.decision ? `${x.decision.action.toUpperCase()}: ${fmt(x.decision.finalValues) || "—"}${x.decision.comment ? `\n"${x.decision.comment}"` : ""}` : "UNDECIDED",
      x.decision ? `${x.decision.reviewer}\n${ts(x.decision.decidedAt)}` : "",
    ]),
  );
  w.heading("Role-name suggestions");
  w.table(
    ["Source", "Name", "Compliance", "Explanation"],
    [0.8, 1.6, 2, 4],
    m.roleNames.suggestions.map((n) => [
      n.source,
      n.name,
      n.validation.compliant ? "Compliant" : n.validation.provisional ? `Provisional (no naming rules)${n.validation.issues.length ? ": " + n.validation.issues.join("; ") : ""}` : `Noncompliant: ${n.validation.issues.join("; ")}`,
      n.explanation,
    ]),
  );
  w.heading("Candidate roles (top 60)");
  w.table(
    ["Role", "Matched transactions", "Match %", "Relevance", "Support"],
    [2.5, 3, 0.7, 0.8, 0.8],
    m.candidateRoles.slice(0, 60).map((c) => [c.role, c.matchedTransactions.join(", "), String(c.matchPct), String(c.relevanceScore), String(c.historicalSupport)]),
  );
  w.heading("Approval");
  w.para("Security Administrator: ______________________     Date: ____________     Signature: ______________________");
  return w.doc.save();
}
