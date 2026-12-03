import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CONFIG, validateConfig } from "../src/lib/engine/config.ts";
import { parseTcodeInput } from "../src/lib/engine/normalize.ts";
import { autoMap, uniqueHeaders } from "../src/lib/engine/mapping.ts";
import { buildRecommendations, buildScope, proposalCovers, rankCandidateRoles } from "../src/lib/engine/scoring.ts";
import { validateRoleName, historicalPatternName } from "../src/lib/engine/naming.ts";
import { batchRecommendations, buildRoleAliases, validateLlmResponse } from "../src/lib/engine/llm-contract.ts";
import type { HistoricalValueRow, UsobtRow } from "../src/lib/engine/types.ts";

const cfg = structuredClone(DEFAULT_CONFIG);

function hist(role: string, object: string, field: string, low: string, high = "", records = 1): HistoricalValueRow {
  return { role, object, field, low, high, records };
}
function usobt(tcode: string, object: string, field: string, low: string, high = ""): UsobtRow {
  return { tcode, object, field, low, high };
}

function run(
  inputs: string[],
  matches: { role: string; matchedTcodes: string[]; roleTcodeCount?: number }[],
  usobtRows: UsobtRow[],
  histRows: HistoricalValueRow[],
) {
  const scope = buildScope(usobtRows);
  const roles = rankCandidateRoles(
    matches.map((m) => ({ ...m, roleTcodeCount: m.roleTcodeCount ?? m.matchedTcodes.length })),
    inputs.length,
    scope,
    histRows,
    new Set(histRows.map((h) => h.role)),
    cfg,
  );
  return { scope, roles, recs: buildRecommendations(scope, roles, histRows, cfg) };
}

test("default config is valid and weights add up", () => {
  assert.equal(validateConfig(DEFAULT_CONFIG).ok, true);
  const bad = structuredClone(DEFAULT_CONFIG);
  bad.weights.evidence.volume = 0.5;
  assert.equal(validateConfig(bad).ok, false);
});

test("input: trims, upper-cases, de-duplicates and rejects invalid codes", () => {
  const r = parseTcodeInput(" fb01\nFB01, me53n;;bad code\nTHIS_IS_WAY_TOO_LONG_TCODE\n@@");
  assert.deepEqual(r.valid, ["FB01", "ME53N"]);
  assert.equal(r.duplicatesRemoved, 1);
  assert.equal(r.rejected.length, 3);
});

test("mapping: detects ALV export headers incl. duplicate 'Authorization Value'", () => {
  const headers = uniqueHeaders(["Name", "Test status type", "Authorization Object", "Authorization Field", "Authorization Value", "Authorization Value", "Changed by"]);
  const m = autoMap("USOBT_C", headers);
  assert.equal(m.tcode, "Name");
  assert.equal(m.type, "Test status type");
  assert.equal(m.low, "Authorization Value");
  assert.equal(m.high, "Authorization Value (2)");
  const a = autoMap("AGR_TCODES", ["Role", "Extended name"]);
  assert.equal(a.role, "Role");
  assert.equal(a.tcode, "Extended name");
  const c = autoMap("AGR_TCODES", ["Role_Name", "TCode_Context"]);
  assert.equal(c.tcode, "TCode_Context");
});

test("AC-01/AC-02: every role with at least one input transaction is a candidate; not all required", () => {
  const { roles } = run(
    ["FB01", "FB03", "ME53N"],
    [
      { role: "Z_A", matchedTcodes: ["FB01", "FB03", "ME53N"] },
      { role: "Z_B", matchedTcodes: ["FB03"] },
      { role: "Z_C", matchedTcodes: ["ME53N"], roleTcodeCount: 40 },
    ],
    [],
    [],
  );
  assert.equal(roles.length, 3);
  assert.equal(roles[0].role, "Z_A");
  assert.equal(roles[0].matchPct, 100);
  assert.ok(roles.find((r) => r.role === "Z_B"), "single-transaction match must not be discarded");
});

test("AC-03/AC-04: only USOBT_C object-fields are in scope; historical-only objects are not recommended", () => {
  const { recs } = run(
    ["FB01"],
    [{ role: "R1", matchedTcodes: ["FB01"] }],
    [usobt("FB01", "F_BKPF_BUK", "ACTVT", "01")],
    [hist("R1", "F_BKPF_BUK", "ACTVT", "01"), hist("R1", "S_DEVELOP", "ACTVT", "02")],
  );
  assert.deepEqual(recs.map((r) => r.key), ["F_BKPF_BUK|ACTVT"]);
});

test("one transaction in many roles: values aggregated and traceable", () => {
  const roles = ["R1", "R2", "R3", "R4"];
  const { recs } = run(
    ["FB01"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB01"] })),
    [usobt("FB01", "F_BKPF_BUK", "ACTVT", "01")],
    roles.map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "01", "", 2)),
  );
  const rec = recs[0];
  assert.equal(rec.values[0].roleCount, 4);
  assert.equal(rec.values[0].records, 8);
  assert.deepEqual(rec.values[0].roles, roles);
  assert.equal(rec.deterministic.type, "historical_consensus");
  assert.equal(rec.deterministic.confidence, "High");
});

test("per-transaction consistency: change activity for FB02 is not diluted by display-only roles", () => {
  const usobtRows = [
    usobt("FB02", "F_BKPF_BUK", "ACTVT", "02"),
    usobt("FB03", "F_BKPF_BUK", "ACTVT", "03"),
  ];
  const matches = [
    ...["D1", "D2", "D3", "D4", "D5", "D6"].map((r) => ({ role: r, matchedTcodes: ["FB03"] })),
    ...["C1", "C2", "C3"].map((r) => ({ role: r, matchedTcodes: ["FB02", "FB03"] })),
  ];
  const histRows = [
    ...["D1", "D2", "D3", "D4", "D5", "D6", "C1", "C2", "C3"].map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "03")),
    ...["C1", "C2", "C3"].map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "02")),
  ];
  const { recs } = run(["FB02", "FB03"], matches, usobtRows, histRows);
  const suggested = recs[0].deterministic.suggested.map((v) => v.low).sort();
  assert.deepEqual(suggested, ["02", "03"]);
});

test("conflicting organizational values: options shown, no forced high confidence", () => {
  const roles = ["R1", "R2", "R3", "R4", "R5"];
  const { recs } = run(
    ["FB01"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB01"] })),
    [usobt("FB01", "F_BKPF_BLA", "BRGRU", "")],
    [
      hist("R1", "F_BKPF_BLA", "BRGRU", "1000"),
      hist("R2", "F_BKPF_BLA", "BRGRU", "1000"),
      hist("R3", "F_BKPF_BLA", "BRGRU", "2000"),
      hist("R4", "F_BKPF_BLA", "BRGRU", "2000"),
      hist("R5", "F_BKPF_BLA", "BRGRU", "3000"),
    ],
  );
  const d = recs[0].deterministic;
  assert.equal(d.type, "manual_review");
  assert.ok(d.flags.includes("CONFLICTING_HISTORY"));
  assert.notEqual(d.confidence, "High");
  assert.equal(recs[0].values.length, 3);
});

test("only wildcard history: high-risk flag and explicit acknowledgement required", () => {
  const roles = ["R1", "R2", "R3"];
  const { recs } = run(
    ["SE16"],
    roles.map((r) => ({ role: r, matchedTcodes: ["SE16"] })),
    [usobt("SE16", "S_TABU_DIS", "DICBERCLS", "")],
    roles.map((r) => hist(r, "S_TABU_DIS", "DICBERCLS", "*")),
  );
  const d = recs[0].deterministic;
  assert.ok(d.flags.includes("WILDCARD"));
  assert.ok(d.flags.includes("SENSITIVE"));
  assert.equal(d.requiresAck, true);
  assert.equal(d.type, "manual_review");
});

test("no historical roles: USOBT_C-only result with low confidence / manual review", () => {
  const { recs } = run(["FB01"], [], [usobt("FB01", "F_BKPF_BUK", "ACTVT", "01"), usobt("FB01", "F_BKPF_BUK", "BUKRS", "$BUKRS")], []);
  for (const r of recs) {
    assert.equal(r.deterministic.confidence, "Low");
    assert.ok(r.deterministic.flags.includes("NO_HISTORY"));
  }
  assert.equal(recs.find((r) => r.field === "BUKRS")!.deterministic.flags.includes("ORG_LEVEL"), true);
});

test("blank values are never converted to wildcard", () => {
  const roles = ["R1", "R2", "R3"];
  const { recs } = run(
    ["FB01"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB01"] })),
    [usobt("FB01", "F_BKPF_BED", "BRGRU", "")],
    roles.map((r) => hist(r, "F_BKPF_BED", "BRGRU", "")),
  );
  assert.deepEqual(recs[0].deterministic.suggested, [{ low: "", high: "" }]);
  assert.ok(recs[0].deterministic.flags.includes("BLANK"));
});

test("values beyond the SU24 proposal are flagged and excluded from the suggestion", () => {
  const roles = ["R1", "R2", "R3"];
  const { recs } = run(
    ["FB03"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB03"] })),
    [usobt("FB03", "F_BKPF_BUK", "ACTVT", "03")],
    [...roles.map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "03")), ...roles.map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "01"))],
  );
  const d = recs[0].deterministic;
  assert.deepEqual(d.suggested, [{ low: "03", high: "" }]);
  assert.ok(d.flags.includes("EXCEEDS_SU24_PROPOSAL"));
  assert.equal(recs[0].values.find((v) => v.low === "01")!.inProposal, false);
});

test("confidence is capped at 60 when fewer than 3 roles support a value", () => {
  const { recs } = run(["FB01"], [{ role: "R1", matchedTcodes: ["FB01"] }], [usobt("FB01", "F_BKPF_BUK", "ACTVT", "01")], [hist("R1", "F_BKPF_BUK", "ACTVT", "01", "", 50)]);
  assert.ok(recs[0].values[0].evidenceScore <= 60);
  assert.equal(recs[0].values[0].capped, true);
});

test("proposal containment for ranges and patterns", () => {
  assert.equal(proposalCovers({ low: "01", high: "03" }, { low: "02", high: "" }), true);
  assert.equal(proposalCovers({ low: "Z*", high: "" }, { low: "ZABC", high: "" }), true);
  assert.equal(proposalCovers({ low: "01", high: "" }, { low: "*", high: "" }), false);
});

test("naming: missing rules -> provisional, never compliant (AC-10)", () => {
  const v = validateRoleName("Z_FI_AP_MNT", cfg, new Set());
  assert.equal(v.provisional, true);
  assert.equal(v.compliant, false);
  const configured = structuredClone(cfg);
  configured.naming.configured = true;
  assert.equal(validateRoleName("Z_FI_AP_MNT", configured, new Set()).compliant, true);
  assert.equal(validateRoleName("SAP_FI_AP", configured, new Set()).compliant, false);
  assert.equal(validateRoleName("Z_FI_AP_MNT", configured, new Set(["Z_FI_AP_MNT"])).compliant, false);
  assert.equal(validateRoleName("Z_THIS_NAME_IS_DEFINITELY_LONGER_THAN_30", configured, null).compliant, false);
});

test("naming: historical pattern follows recurring structure", () => {
  const roles = ["Z3:MM_PUR_REQ_RELEASE_51_AH56", "Z3:MM_PUR_REQ_RELEASE_42_AH14", "Z3:MM_PUR_REQ_RELEASE_30_D011"].map((role) => ({
    role, matchedTcodes: ["ME54N"], matchCount: 1, matchPct: 100, roleTcodeCount: 5, historicalSupport: 0, relevance: 80, inAgr1251: true,
  }));
  const s = historicalPatternName(roles, cfg, new Set(roles.map((r) => r.role)));
  assert.ok(s);
  assert.ok(s!.name.startsWith("Z3:MM_PUR_REQ_RELEASE"));
});

test("LLM guardrails (AC-05): invented object rejects the whole answer; unsupported value rejected", () => {
  const roles = ["R1", "R2", "R3"];
  const { recs } = run(
    ["FB01"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB01"] })),
    [usobt("FB01", "F_BKPF_BUK", "ACTVT", "01")],
    roles.map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "01")),
  );
  const batch = batchRecommendations(recs, 40)[0];
  const aliases = buildRoleAliases(roles, "aliases");
  const invented = JSON.stringify({ recommendations: [{ object: "S_DEVELOP", field: "ACTVT", suggested_values: [{ low: "02" }], recommendation_type: "historical_consensus", reason: "x", supporting_roles: [], confidence_label: "High", risk_flags: [] }] });
  assert.match(validateLlmResponse(invented, batch, aliases).batchError ?? "", /outside the supplied/);

  const unsupported = JSON.stringify({ recommendations: [{ object: "F_BKPF_BUK", field: "ACTVT", suggested_values: [{ low: "*" }], recommendation_type: "historical_consensus", reason: "x", supporting_roles: ["R1"], confidence_label: "High", risk_flags: [] }] });
  const u = validateLlmResponse(unsupported, batch, aliases);
  assert.equal(u.batchError, null);
  assert.equal(u.suggestions.size, 0);
  assert.equal(u.itemErrors.size, 1);

  const good = "```json\n" + JSON.stringify({ recommendations: [{ id: "I1", object: "F_BKPF_BUK", field: "ACTVT", suggested_values: [{ low: "01" }], recommendation_type: "historical_consensus", reason: "All roles", supporting_roles: ["R1", "R99"], confidence_label: "Low", risk_flags: [] }], role_name_suggestions: [{ name: "z_fi_post", explanation: "x" }] }) + "\n```";
  const g = validateLlmResponse(good, batch, aliases);
  assert.equal(g.batchError, null);
  assert.deepEqual(g.suggestions.get("F_BKPF_BUK|ACTVT")!.supportingRoles, ["R1"]);
  assert.ok(g.notes.some((n) => n.includes("R99")));
  assert.ok(g.notes.some((n) => n.includes("ignored")), "model confidence must not override application score");
  assert.equal(g.names[0].name, "Z_FI_POST");

  assert.match(validateLlmResponse("not json at all", batch, aliases).batchError ?? "", /Malformed/);
});

test("out-of-proposal noise does not create a conflict for in-proposal consensus", () => {
  const roles = ["R1", "R2", "R3", "R4", "R5"];
  const { recs } = run(
    ["FB03"],
    roles.map((r) => ({ role: r, matchedTcodes: ["FB03"] })),
    [usobt("FB03", "F_BKPF_BUK", "ACTVT", "03")],
    [...roles.map((r) => hist(r, "F_BKPF_BUK", "ACTVT", "03")), hist("R1", "F_BKPF_BUK", "ACTVT", "01"), hist("R2", "F_BKPF_BUK", "ACTVT", "01")],
  );
  const d = recs[0].deterministic;
  assert.equal(d.type, "historical_consensus");
  assert.ok(!d.flags.includes("CONFLICTING_HISTORY"));
  assert.deepEqual(d.suggested, [{ low: "03", high: "" }]);
});

test("naming: access words are never used as the process segment", async () => {
  const { inferNamingContext } = await import("../src/lib/engine/naming.ts");
  const roles = ["Z2:FI_AP_DISPLAY", "Z2:FI_AP_DISPLAY_02", "Z2:FI_GL_DISPLAY", "Z2:FI_AP_POSTING"].map((role) => ({
    role, matchedTcodes: ["FB03"], matchCount: 1, matchPct: 100, roleTcodeCount: 5, historicalSupport: 0, relevance: 80, inAgr1251: true,
  }));
  const ctx = inferNamingContext(roles, ["FB03"], []);
  assert.equal(ctx.module, "FI");
  assert.equal(ctx.process, "AP");
});
