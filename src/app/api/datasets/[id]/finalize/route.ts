import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { finalizeDataset } from "@/lib/server/datasets";
import { audit } from "@/lib/server/audit";

export const maxDuration = 60;

const Finalize = z.object({
  fileRowCount: z.number().int().min(0),
  clientRejected: z.number().int().min(0).default(0),
  rejectedSamples: z.array(z.object({ row: z.number().int(), reason: z.string().max(300) })).max(50).default([]),
  mergeWithActive: z.boolean().default(false),
});

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("uploadData");
  const { id } = await params;
  const b = await body(req, Finalize);
  const res = await finalizeDataset(id, s.username, b);
  await audit(s.username, "dataset.activated", "dataset", id, { rowCount: res.rowCount, merged: b.mergeWithActive, superseded: res.superseded, warnings: res.quality.warnings?.map((w) => w.code) });
  return ok(res);
});
