import { ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { runLlmStep } from "@/lib/server/llm";
import { db } from "@/lib/server/db";

export const maxDuration = 60;

export const POST = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  const s = await requirePermission("createAnalysis");
  const { id } = await params;
  try {
    return ok({ llm: await runLlmStep(id, s.username) });
  } catch (e) {
    // never leave the run stuck in "running"
    const sql = await db();
    await sql`update analyses set llm = llm || ${sql.json({ status: "failed", message: "AI step failed unexpectedly; deterministic analysis is unaffected. Retry is possible.", finishedAt: new Date().toISOString() } as never)} where id = ${id} and llm->>'status' = 'running'`;
    throw e;
  }
});
