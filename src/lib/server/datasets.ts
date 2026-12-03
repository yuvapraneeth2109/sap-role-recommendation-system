import "server-only";
import { createHash } from "node:crypto";
import { DATASET_COLUMNS, EXCEL_TRUNCATION_ROW_COUNTS } from "../engine/mapping";
import { isSapFlagSet, normalizeSapKey, normalizeSapValue } from "../engine/normalize";
import type { DatasetKind } from "../engine/types";
import { db, HttpError } from "./db";
import { getConfig } from "./config-store";

export const MAX_ROWS_PER_CHUNK = 5000;

const TABLE: Record<DatasetKind, "agr_tcodes" | "usobt_c" | "agr_1251"> = {
  AGR_TCODES: "agr_tcodes",
  USOBT_C: "usobt_c",
  AGR_1251: "agr_1251",
};

export interface DatasetRow {
  id: string;
  kind: DatasetKind;
  status: string;
  label: string;
  file_name: string;
  extract_date: string | null;
  system_id: string | null;
  column_mapping: Record<string, string | null>;
  raw_row_count: number;
  rejected_row_count: number;
  row_count: number;
  duplicate_count: number;
  quality: Quality;
  uploaded_by: string;
  created_at: string;
  activated_at: string | null;
  rows_purged: boolean;
}

export interface Quality {
  stats?: Record<string, number | string>;
  warnings?: { code: string; message: string; severity: "info" | "warning" | "error" }[];
  rejectedSamples?: { row: number; reason: string }[];
  distribution?: Record<string, number>;
  parts?: string[];
}

function rowHash(parts: string[]): bigint {
  const h = createHash("sha1").update(parts.join("\u0001")).digest();
  return h.readBigInt64BE(0);
}

export async function createDataset(input: {
  kind: DatasetKind;
  label: string;
  fileName: string;
  extractDate: string | null;
  systemId: string | null;
  mapping: Record<string, string | null>;
  uploadedBy: string;
}): Promise<string> {
  const sql = await db();
  const [r] = await sql`
    insert into datasets (kind, status, label, file_name, extract_date, system_id, column_mapping, uploaded_by)
    values (${input.kind}, 'loading', ${input.label}, ${input.fileName}, ${input.extractDate}, ${input.systemId},
            ${sql.json(input.mapping as never)}, ${input.uploadedBy})
    returning id`;
  return r.id;
}

async function loadingDataset(id: string, user: string) {
  const sql = await db();
  const [d] = await sql`select id, kind, status, uploaded_by from datasets where id = ${id}`;
  if (!d) throw new HttpError(404, "Dataset not found");
  if (d.status !== "loading") throw new HttpError(409, `Dataset is ${d.status}; rows can only be added while loading`);
  if (d.uploaded_by !== user) throw new HttpError(403, "Only the uploader can add rows to this dataset");
  return d as { id: string; kind: DatasetKind };
}

/**
 * Inserts one chunk. Rows arrive as arrays in the logical column order of DATASET_COLUMNS[kind].
 * Exact duplicates are dropped by the (dataset_id, row_hash) unique index; raw count is kept.
 */
export async function insertChunk(id: string, user: string, rows: string[][]): Promise<{ inserted: number; rejected: { row: number; reason: string }[] }> {
  if (rows.length > MAX_ROWS_PER_CHUNK) throw new HttpError(413, `At most ${MAX_ROWS_PER_CHUNK} rows per chunk`);
  const d = await loadingDataset(id, user);
  const cols = DATASET_COLUMNS[d.kind];
  const rejected: { row: number; reason: string }[] = [];
  const records: Record<string, unknown>[] = [];

  rows.forEach((raw, i) => {
    if (!Array.isArray(raw) || raw.length !== cols.length) {
      rejected.push({ row: i, reason: "Wrong number of columns" });
      return;
    }
    const rec: Record<string, unknown> = { dataset_id: id };
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c];
      const v = col.key === "low" || col.key === "high" ? normalizeSapValue(raw[c]) : normalizeSapKey(raw[c]);
      if (col.required && col.key !== "low" && !v) {
        rejected.push({ row: i, reason: `Missing ${col.label}` });
        return;
      }
      if (v.length > 200) {
        rejected.push({ row: i, reason: `${col.label} longer than 200 characters` });
        return;
      }
      rec[col.key] = col.key === "deleted" ? isSapFlagSet(v) : v;
    }
    rec.row_hash = rowHash(cols.map((c) => String(rec[c.key] ?? "")));
    records.push(rec);
  });

  const sql = await db();
  let inserted = 0;
  if (records.length) {
    const columns = ["dataset_id", ...cols.map((c) => c.key), "row_hash"];
    const res = await sql`insert into ${sql(TABLE[d.kind])} ${sql(records as never, columns as never)} on conflict (dataset_id, row_hash) do nothing`;
    inserted = res.count;
  }
  await sql`update datasets set raw_row_count = raw_row_count + ${rows.length}, rejected_row_count = rejected_row_count + ${rejected.length} where id = ${id}`;
  return { inserted, rejected: rejected.slice(0, 50) };
}

export async function abortDataset(id: string, user: string) {
  await loadingDataset(id, user);
  const sql = await db();
  await sql`delete from datasets where id = ${id} and status = 'loading'`;
}

export async function finalizeDataset(
  id: string,
  user: string,
  clientInfo: { fileRowCount: number; clientRejected: number; rejectedSamples: { row: number; reason: string }[]; mergeWithActive?: boolean },
) {
  const d = await loadingDataset(id, user);
  const sql = await db();
  const { config } = await getConfig();
  const table = TABLE[d.kind];
  const [{ n: fileRows }] = await sql`select count(*)::int as n from ${sql(table)} where dataset_id = ${id}`;
  if (fileRows === 0) throw new HttpError(422, "No valid rows were imported. Check the column mapping.");

  // Multi-part extracts: add the rows of the current active snapshot (exact duplicates are skipped).
  let mergedFrom: { id: string; parts: string[] } | null = null;
  if (clientInfo.mergeWithActive) {
    const [prev] = await sql`select id, file_name, quality, rows_purged from datasets where kind = ${d.kind} and status = 'active'`;
    if (prev && !prev.rows_purged) {
      const dataCols = [...DATASET_COLUMNS[d.kind].map((c) => c.key), "row_hash"];
      // identifiers are fixed constants from DATASET_COLUMNS, values are bound parameters
      const colList = dataCols.map((c) => `"${c}"`).join(", ");
      await sql.unsafe(
        `insert into ${table} (dataset_id, ${colList}) select $1::uuid, ${colList} from ${table} where dataset_id = $2::uuid on conflict (dataset_id, row_hash) do nothing`,
        [id, prev.id as string],
      );
      const prevParts = ((prev.quality as Quality)?.parts as string[] | undefined) ?? [prev.file_name as string];
      mergedFrom = { id: prev.id as string, parts: prevParts };
    }
  }
  const [{ n }] = await sql`select count(*)::int as n from ${sql(table)} where dataset_id = ${id}`;
  const [meta] = await sql`select raw_row_count, rejected_row_count from datasets where id = ${id}`;
  const quality = await computeQuality(d.kind, id, clientInfo.fileRowCount);
  quality.rejectedSamples = clientInfo.rejectedSamples.slice(0, 50);
  const [self] = await sql`select file_name from datasets where id = ${id}`;
  quality.parts = mergedFrom ? [...mergedFrom.parts, self.file_name as string] : [self.file_name as string];
  if (mergedFrom) {
    quality.warnings!.unshift({
      code: "MERGED_PARTS",
      severity: "info",
      message: `Combined snapshot of ${quality.parts.length} files (${quality.parts.join(", ")}): ${fileRows.toLocaleString()} rows from this file + previous snapshot = ${n.toLocaleString()} unique rows.`,
    });
    // a part file can legitimately be big; only keep the truncation warning if the part itself hit the limit
  }
  const totalRejected = meta.rejected_row_count + clientInfo.clientRejected;
  if (totalRejected > 0)
    quality.warnings!.push({
      code: "REJECTED_ROWS",
      severity: totalRejected / Math.max(1, clientInfo.fileRowCount) > 0.05 ? "error" : "warning",
      message: `${totalRejected} of ${clientInfo.fileRowCount} row(s) were rejected (missing required values or malformed)${
        clientInfo.rejectedSamples[0] ? `, starting at file row ${clientInfo.rejectedSamples[0].row}: ${clientInfo.rejectedSamples[0].reason}` : ""
      }. Rejected rows are not used. If they start right after row 65,536, the file was damaged by the legacy Excel row limit.`,
    });

  const previous = await sql.begin(async (tx) => {
    const prev = await tx`update datasets set status = 'superseded' where kind = ${d.kind} and status = 'active' returning id`;
    await tx`
      update datasets set status = 'active', activated_at = now(), row_count = ${n},
        raw_row_count = ${clientInfo.fileRowCount}::int,
        duplicate_count = ${Math.max(0, clientInfo.fileRowCount - totalRejected - fileRows)}::int,
        rejected_row_count = ${totalRejected}::int,
        quality = ${tx.json(quality as never)}
      where id = ${id}`;
    return prev.map((p) => p.id as string);
  });

  if (config.data.purgeSupersededRows) {
    for (const pid of previous) {
      await sql`delete from ${sql(table)} where dataset_id = ${pid}`;
      await sql`update datasets set rows_purged = true where id = ${pid}`;
    }
  }
  return { rowCount: n, superseded: previous, quality };
}

async function computeQuality(kind: DatasetKind, id: string, fileRowCount: number): Promise<Quality> {
  const sql = await db();
  const warnings: NonNullable<Quality["warnings"]> = [];
  const stats: Record<string, number | string> = {};
  let distribution: Record<string, number> = {};

  if (EXCEL_TRUNCATION_ROW_COUNTS.includes(fileRowCount)) {
    warnings.push({
      code: "POSSIBLE_TRUNCATION",
      severity: "error",
      message: `The file has exactly ${fileRowCount.toLocaleString()} data rows — the Excel row limit. The extract was almost certainly cut off. Re-extract the full table (SE16N → download as CSV, or use a modern .xlsx export).`,
    });
  }

  if (kind === "AGR_TCODES") {
    const [s] = await sql`select count(distinct role)::int roles, count(distinct tcode)::int tcodes from agr_tcodes where dataset_id = ${id}`;
    Object.assign(stats, s);
    const types = await sql`select coalesce(nullif(type,''),'(none)') t, count(*)::int n from agr_tcodes where dataset_id = ${id} group by 1 order by 2 desc limit 10`;
    distribution = Object.fromEntries(types.map((t) => [t.t, t.n]));
  }

  if (kind === "USOBT_C") {
    const [s] = await sql`select count(distinct tcode)::int tcodes, count(distinct object)::int objects, min(tcode) first_tcode, max(tcode) last_tcode from usobt_c where dataset_id = ${id}`;
    Object.assign(stats, s);
    const types = await sql`select coalesce(nullif(type,''),'(none)') t, count(*)::int n from usobt_c where dataset_id = ${id} group by 1 order by 2 desc`;
    distribution = Object.fromEntries(types.map((t) => [t.t, t.n]));
    if (warnings.some((w) => w.code === "POSSIBLE_TRUNCATION"))
      warnings.push({ code: "TRUNCATION_RANGE", severity: "error", message: `Transactions in this extract run alphabetically from ${s.first_tcode} to ${s.last_tcode}; transactions after ${s.last_tcode} have no USOBT_C mapping.` });
    const [lz] = await sql`select count(*)::int n from usobt_c where dataset_id = ${id} and field = 'ACTVT' and low ~ '^[0-9]$'`;
    if (lz.n > 0) warnings.push({ code: "LEADING_ZERO_LOSS", severity: "error", message: `${lz.n} ACTVT values have a single digit (e.g. "1" instead of "01"). Excel probably removed leading zeros — export as text/CSV.` });
    const [agr] = await sql`
      select count(distinct t.tcode)::int total, count(distinct t.tcode) filter (where exists (select 1 from usobt_c u where u.dataset_id = ${id} and u.tcode = t.tcode))::int covered
      from agr_tcodes t join datasets d on d.id = t.dataset_id and d.status = 'active'`;
    if (agr.total > 0) {
      stats.agr_tcodes_covered = `${agr.covered} of ${agr.total}`;
      if (agr.covered / agr.total < 0.5)
        warnings.push({ code: "LOW_TCODE_COVERAGE", severity: "warning", message: `Only ${agr.covered} of ${agr.total} transactions used in the active AGR_TCODES snapshot have USOBT_C data.` });
    }
  }

  if (kind === "AGR_1251") {
    const [s] = await sql`select count(distinct role)::int roles, count(distinct object)::int objects, count(*) filter (where deleted)::int deleted_rows from agr_1251 where dataset_id = ${id}`;
    Object.assign(stats, s);
    if (s.deleted_rows > 0) warnings.push({ code: "DELETED_ROWS", severity: "info", message: `${s.deleted_rows} rows are flagged DELETED and are excluded from prediction.` });
    const [lz] = await sql`select count(*)::int n from agr_1251 where dataset_id = ${id} and field = 'ACTVT' and low ~ '^[0-9]$'`;
    if (lz.n > 0) warnings.push({ code: "LEADING_ZERO_LOSS", severity: "error", message: `${lz.n} ACTVT values have a single digit (e.g. "1" instead of "01"). Excel probably removed leading zeros — export as text/CSV.` });
    const missing = await sql`
      select distinct t.role from agr_tcodes t join datasets d on d.id = t.dataset_id and d.status = 'active'
      where not exists (select 1 from agr_1251 a where a.dataset_id = ${id} and a.role = t.role) limit 21`;
    const [mc] = await sql`
      select count(distinct t.role)::int n from agr_tcodes t join datasets d on d.id = t.dataset_id and d.status = 'active'
      where not exists (select 1 from agr_1251 a where a.dataset_id = ${id} and a.role = t.role)`;
    if (mc.n > 0)
      warnings.push({
        code: "ROLES_MISSING_IN_AGR_1251",
        severity: "warning",
        message: `${mc.n} role(s) in AGR_TCODES have no AGR_1251 rows (e.g. ${missing.slice(0, 5).map((m) => m.role).join(", ")}). Composite roles have no own authorizations; for single roles, check the extract.`,
      });
  }
  return { stats, warnings, distribution };
}

export async function listDatasets(): Promise<DatasetRow[]> {
  const sql = await db();
  return (await sql`select * from datasets where status <> 'loading' or created_at > now() - interval '1 day' order by created_at desc limit 100`) as unknown as DatasetRow[];
}

export async function activeDatasets(): Promise<Partial<Record<DatasetKind, DatasetRow>>> {
  const sql = await db();
  const rows = (await sql`select * from datasets where status = 'active'`) as unknown as DatasetRow[];
  return Object.fromEntries(rows.map((r) => [r.kind, r]));
}
