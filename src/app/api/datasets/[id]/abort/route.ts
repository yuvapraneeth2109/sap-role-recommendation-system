import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { abortDataset } from "@/lib/server/datasets";
import { audit } from "@/lib/server/audit";

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  const s = await requirePermission("uploadData");
  const { id } = await params;
  await abortDataset(id, s.username);
  await audit(s.username, "dataset.upload_aborted", "dataset", id, {});
  return ok({ ok: true });
});
