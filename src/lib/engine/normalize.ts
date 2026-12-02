import type { TcodeInputResult } from "./types.ts";

// SAP transaction codes: max 20 characters; letters, digits, underscore, slash (namespaces),
// hyphen and dot occur in customer/partner transactions.
const TCODE_RE = /^[A-Z0-9_/\-.]{1,20}$/;
export const MAX_INPUT_TCODES = 500;

/**
 * Parses free text (multiline paste, comma/semicolon/tab separated) into normalized
 * transaction codes: trimmed, upper-cased, de-duplicated, format-validated.
 */
export function parseTcodeInput(raw: string | string[]): TcodeInputResult {
  const tokens = (Array.isArray(raw) ? raw : raw.split(/[\r\n,;\t]+/))
    .map((t) => String(t ?? "").replace(/ /g, " ").trim())
    .filter((t) => t.length > 0);

  const seen = new Set<string>();
  const valid: string[] = [];
  const rejected: { input: string; reason: string }[] = [];
  let duplicatesRemoved = 0;

  for (const token of tokens) {
    const t = token.toUpperCase();
    if (/\s/.test(t)) {
      rejected.push({ input: token, reason: "Contains spaces — enter one transaction per line" });
      continue;
    }
    if (!TCODE_RE.test(t)) {
      rejected.push({
        input: token,
        reason: t.length > 20 ? "Longer than 20 characters" : "Invalid characters for an SAP transaction code",
      });
      continue;
    }
    if (seen.has(t)) {
      duplicatesRemoved++;
      continue;
    }
    seen.add(t);
    valid.push(t);
  }

  if (valid.length > MAX_INPUT_TCODES) {
    for (const t of valid.splice(MAX_INPUT_TCODES)) {
      rejected.push({ input: t, reason: `Exceeds the limit of ${MAX_INPUT_TCODES} transactions per analysis` });
    }
  }
  return { valid, rejected, duplicatesRemoved };
}

/** Normalizes an SAP authorization value without changing its meaning. Never turns blank into '*'. */
export function normalizeSapValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v).replace(/ /g, " ").trim();
}

export function normalizeSapKey(v: unknown): string {
  return normalizeSapValue(v).toUpperCase();
}

/** SAP DELETED / flag columns: 'X' means set. */
export function isSapFlagSet(v: unknown): boolean {
  const s = normalizeSapValue(v).toUpperCase();
  return s === "X" || s === "TRUE" || s === "1" || s === "Y";
}
