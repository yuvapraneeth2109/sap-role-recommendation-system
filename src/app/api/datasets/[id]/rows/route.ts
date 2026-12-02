import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { insertChunk, MAX_ROWS_PER_CHUNK } from "@/lib/server/datasets";

export const maxDuration = 60;

const Rows = z.object({ rows: z.array(z.array(z.string().max(1000))).max(MAX_ROWS_PER_CHUNK) });

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("uploadData");
  const { id } = await params;
  const { rows } = await body(req, Rows);
  return ok(await insertChunk(id, s.username, rows));
});
