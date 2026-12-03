import { z } from "zod";
import { body, ok, route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/auth";
import { finishLlm, runLlmBatch, startLlm } from "@/lib/server/llm";

export const maxDuration = 60;

// The browser drives the AI step: { phase: "start" } → { phase: "batch", index } for each batch → { phase: "finish" }.
const Step = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("start") }),
  z.object({ phase: z.literal("batch"), index: z.number().int().min(0).max(1000) }),
  z.object({ phase: z.literal("finish"), clientFailures: z.array(z.string().max(500)).max(100).default([]) }),
]);

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const s = await requirePermission("createAnalysis");
  const { id } = await params;
  const step = await body(req, Step);
  if (step.phase === "start") return ok(await startLlm(id));
  if (step.phase === "batch") return ok(await runLlmBatch(id, step.index));
  return ok({ llm: await finishLlm(id, s.username, step.clientFailures) });
});
