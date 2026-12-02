import { route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { currentDecisions, getAnalysis } from "@/lib/server/analysis";
import { buildExportModel, toCsv, toPdf, toXlsx } from "@/lib/server/export";
import { HttpError } from "@/lib/server/db";
import { audit } from "@/lib/server/audit";

export const maxDuration = 60;

export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("export");
  const { id } = await params;
  const format = new URL(req.url).searchParams.get("format") ?? "json";
  if (!["json", "csv", "xlsx", "pdf"].includes(format)) throw new HttpError(400, "format must be pdf, xlsx, csv or json");
  const a = await getAnalysis(id);
  const model = buildExportModel(a, await currentDecisions(id), s.username);
  const base = `role-recommendation-${id.slice(0, 8)}`;
  await audit(s.username, "analysis.export", "analysis", id, { format });
  const headers = (type: string, ext: string) => ({ "Content-Type": type, "Content-Disposition": `attachment; filename="${base}.${ext}"`, "Cache-Control": "no-store" });
  switch (format) {
    case "csv":
      return new Response(toCsv(model), { headers: headers("text/csv; charset=utf-8", "csv") });
    case "xlsx":
      return new Response(new Uint8Array(toXlsx(model)), { headers: headers("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx") });
    case "pdf":
      return new Response(new Uint8Array(await toPdf(model)), { headers: headers("application/pdf", "pdf") });
    default:
      return new Response(JSON.stringify(model, null, 2), { headers: headers("application/json; charset=utf-8", "json") });
  }
});
