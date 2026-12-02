"use client";

import Papa from "papaparse";
import { DATASET_COLUMNS, uniqueHeaders } from "@/lib/engine/mapping";
import type { DatasetKind } from "@/lib/engine/types";

// Client-side parsing keeps large SAP extracts off the 4.5 MB serverless request limit:
// files are parsed in the browser and sent as 5,000-row JSON chunks.

export type Encoding = "utf-8" | "utf-16le" | "windows-1252";

export interface ParsedPreview {
  kind: "csv" | "xlsx";
  sheets: string[];
  sheet: string;
  rows: string[][]; // first rows only for CSV; all rows for XLSX
  allRowsLoaded: boolean;
}

export function isCsv(file: File) {
  return /\.(csv|txt|tsv)$/i.test(file.name);
}

export async function parsePreview(file: File, encoding: Encoding, sheet?: string): Promise<ParsedPreview> {
  if (isCsv(file)) {
    const rows = await new Promise<string[][]>((resolve, reject) =>
      Papa.parse<string[]>(file, {
        preview: 60,
        encoding,
        skipEmptyLines: "greedy",
        complete: (r) => resolve(r.data.map((row) => row.map((c) => String(c ?? "")))),
        error: (e) => reject(e),
      }),
    );
    return { kind: "csv", sheets: [], sheet: "", rows, allRowsLoaded: false };
  }
  if (!/\.(xlsx|xlsm|xls)$/i.test(file.name)) throw new Error("Unsupported file type. Use .csv, .txt or .xlsx.");
  const XLSX = await import("@e965/xlsx");
  const buf = await file.arrayBuffer();
  let wb;
  try {
    wb = XLSX.read(buf, { type: "array", dense: true, cellDates: false });
  } catch (e) {
    const msg = String((e as Error).message || e);
    if (/password|encrypt/i.test(msg)) throw new Error("The workbook is password-protected or encrypted. Remove the protection and export again.");
    throw new Error(`The file could not be read as Excel (${msg}). Re-export it or save as CSV.`);
  }
  const name = sheet && wb.SheetNames.includes(sheet) ? sheet : wb.SheetNames[0];
  const ws = wb.Sheets[name];
  if (!ws) throw new Error("The workbook has no sheets");
  const rows = (XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: false }) as unknown[][]).map((r) => r.map((c) => String(c ?? "")));
  return { kind: "xlsx", sheets: wb.SheetNames, sheet: name, rows, allRowsLoaded: true };
}

export function headersAt(rows: string[][], headerRow: number): string[] {
  return uniqueHeaders(rows[headerRow] ?? []);
}

export interface Mapper {
  map: (row: string[]) => string[] | null; // null = empty row (skip)
  missingRequired: (mapped: string[]) => string | null;
}

export function makeMapper(kind: DatasetKind, headers: string[], mapping: Record<string, string | null>): Mapper {
  const cols = DATASET_COLUMNS[kind];
  const idx = cols.map((c) => (mapping[c.key] ? headers.indexOf(mapping[c.key]!) : -1));
  return {
    map: (row) => {
      if (row.every((c) => String(c ?? "").trim() === "")) return null;
      return idx.map((i) => (i >= 0 ? String(row[i] ?? "") : ""));
    },
    missingRequired: (mapped) => {
      for (let i = 0; i < cols.length; i++) {
        if (cols[i].required && cols[i].key !== "low" && !mapped[i].trim()) return `Missing ${cols[i].label}`;
      }
      return null;
    },
  };
}

/** Streams CSV data rows (after the header row) in batches; awaits the callback between batches. */
export function streamCsv(file: File, encoding: Encoding, headerRow: number, onRows: (rows: string[][]) => Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = 0;
    Papa.parse<string[]>(file, {
      encoding,
      skipEmptyLines: "greedy",
      chunkSize: 1024 * 1024 * 2,
      chunk: (res, parser) => {
        if (signal.aborted) {
          parser.abort();
          return;
        }
        let data = res.data as string[][];
        if (seen <= headerRow) {
          const skip = Math.max(0, headerRow + 1 - seen);
          seen += data.length;
          data = data.slice(skip);
        } else seen += data.length;
        parser.pause();
        onRows(data.map((r) => r.map((c) => String(c ?? ""))))
          .then(() => parser.resume())
          .catch((e) => {
            parser.abort();
            reject(e);
          });
      },
      complete: () => (signal.aborted ? reject(new Error("Upload cancelled")) : resolve()),
      error: (e) => reject(e),
    });
  });
}
