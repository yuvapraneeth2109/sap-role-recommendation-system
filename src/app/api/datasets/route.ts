import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { createDataset, listDatasets } from "@/lib/server/datasets";
import { audit } from "@/lib/server/audit";
import { DATASET_COLUMNS, missingRequired } from "@/lib/engine/mapping";
import { HttpError } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  await requirePermission("viewData");
  return ok({ datasets: await listDatasets() });
});

const Create = z.object({
  kind: z.enum(["AGR_TCODES", "USOBT_C", "AGR_1251"]),
  label: z.string().trim().max(120).default(""),
  fileName: z.string().trim().min(1).max(255),
  extractDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  systemId: z.string().trim().max(20).nullable().default(null),
  mapping: z.record(z.string(), z.string().max(200).nullable()),
});

export const POST = route(async (req) => {
  const s = await requirePermission("uploadData");
  const b = await body(req, Create);
  const known = new Set(DATASET_COLUMNS[b.kind].map((c) => c.key));
  for (const k of Object.keys(b.mapping)) if (!known.has(k)) throw new HttpError(400, `Unknown mapping column ${k}`);
  const missing = missingRequired(b.kind, b.mapping);
  if (missing.length) throw new HttpError(422, `Required columns are not mapped: ${missing.join(", ")}`);
  const id = await createDataset({ ...b, label: b.label || b.fileName, uploadedBy: s.username });
  await audit(s.username, "dataset.upload_started", "dataset", id, { kind: b.kind, fileName: b.fileName, mapping: b.mapping, extractDate: b.extractDate });
  return ok({ id }, { status: 201 });
});
