import type { DatasetKind } from "./types.ts";

// Column mapping configuration. Files are never read by fixed column position:
// every import maps source headers to logical columns, auto-suggested from known
// SAP technical names and common SE16/SE16N/ALV export labels.

export interface LogicalColumn {
  key: string;
  label: string;
  required: boolean;
  synonyms: string[]; // lower-cased, compared after removing spaces/underscores
  help: string;
}

export const DATASET_COLUMNS: Record<DatasetKind, LogicalColumn[]> = {
  AGR_TCODES: [
    {
      key: "role",
      label: "Role (AGR_NAME)",
      required: true,
      synonyms: ["agr_name", "role", "rolename", "role_name", "role name", "activitygroup", "single role"],
      help: "Technical role name",
    },
    {
      key: "tcode",
      label: "Transaction (TCODE)",
      required: true,
      synonyms: ["tcode", "transaction", "transactioncode", "extended name", "extendedname", "tcode_context", "report", "t-code"],
      help: "Transaction code assigned to the role",
    },
    {
      key: "type",
      label: "Type (TYPE)",
      required: false,
      synonyms: ["type", "menu type", "object type"],
      help: "Optional. TR = transaction. Other types are still imported.",
    },
  ],
  USOBT_C: [
    {
      key: "tcode",
      label: "Name / transaction (NAME)",
      required: true,
      synonyms: ["name", "tcode", "transaction", "obj_name"],
      help: "Transaction or application name",
    },
    {
      key: "type",
      label: "Type (TYPE)",
      required: false,
      synonyms: ["type", "test status type", "application type", "obj_type"],
      help: "TR = transaction, RF = RFC function, HS = HTTP service, HT = external service",
    },
    {
      key: "object",
      label: "Authorization object (OBJECT)",
      required: true,
      synonyms: ["object", "authorization object", "auth object", "authobject"],
      help: "Authorization object",
    },
    {
      key: "field",
      label: "Authorization field (FIELD)",
      required: true,
      synonyms: ["field", "authorization field", "auth field", "fieldname", "field name"],
      help: "Authorization field",
    },
    {
      key: "low",
      label: "Value from (LOW)",
      required: true,
      synonyms: ["low", "authorization value", "value", "from", "value from", "von"],
      help: "Proposal value (from)",
    },
    {
      key: "high",
      label: "Value to (HIGH)",
      required: false,
      synonyms: ["high", "authorization value (2)", "to", "value to", "bis"],
      help: "Proposal value (to) — only for intervals",
    },
  ],
  AGR_1251: [
    {
      key: "role",
      label: "Role (AGR_NAME)",
      required: true,
      synonyms: ["agr_name", "role", "rolename", "role name"],
      help: "Technical role name",
    },
    {
      key: "object",
      label: "Authorization object (OBJECT)",
      required: true,
      synonyms: ["object", "authorization object", "auth object"],
      help: "Authorization object",
    },
    {
      key: "auth",
      label: "Authorization (AUTH)",
      required: false,
      synonyms: ["auth", "authorization", "authorization name"],
      help: "Authorization instance name",
    },
    {
      key: "field",
      label: "Field (FIELD)",
      required: true,
      synonyms: ["field", "field name", "authorization field", "fieldname"],
      help: "Authorization field",
    },
    {
      key: "low",
      label: "Value from (LOW)",
      required: true,
      synonyms: ["low", "authorization value", "value", "from", "value from", "field value"],
      help: "Field value (from)",
    },
    {
      key: "high",
      label: "Value to (HIGH)",
      required: false,
      synonyms: ["high", "authorization value (2)", "to", "value to"],
      help: "Field value (to) — only for intervals",
    },
    {
      key: "deleted",
      label: "Deleted flag (DELETED)",
      required: false,
      synonyms: ["deleted", "deletion indicator", "del"],
      help: "X = authorization deleted/inactive. Deleted rows are kept for audit but excluded from prediction.",
    },
  ],
};

const squash = (s: string) => s.toLowerCase().replace(/[\s_\-.]+/g, "");

/** Makes duplicate headers unique: "Authorization Value", "Authorization Value (2)". */
export function uniqueHeaders(headers: unknown[]): string[] {
  const counts = new Map<string, number>();
  return headers.map((h, i) => {
    const base = String(h ?? "").trim() || `Column ${i + 1}`;
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

/** Suggests source header for each logical column. Exact technical names win over labels. */
export function autoMap(kind: DatasetKind, headers: string[]): Record<string, string | null> {
  const cols = DATASET_COLUMNS[kind];
  const used = new Set<string>();
  const result: Record<string, string | null> = {};
  for (const col of cols) {
    let match: string | null = null;
    for (const syn of col.synonyms) {
      const target = squash(syn);
      const found = headers.find((h) => !used.has(h) && squash(h) === target);
      if (found) {
        match = found;
        break;
      }
    }
    result[col.key] = match;
    if (match) used.add(match);
  }
  return result;
}

export function missingRequired(kind: DatasetKind, mapping: Record<string, string | null>): string[] {
  return DATASET_COLUMNS[kind].filter((c) => c.required && !mapping[c.key]).map((c) => c.label);
}

/** Excel row limits — an extract with exactly this many data rows was almost certainly truncated. */
export const EXCEL_TRUNCATION_ROW_COUNTS = [65535, 65536, 1048575, 1048576];
