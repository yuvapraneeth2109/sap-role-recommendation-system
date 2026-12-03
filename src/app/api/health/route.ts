import { NextResponse } from "next/server";
import { db, dbConfigured } from "@/lib/server/db";
import { getLlmSettings, toEndpoint } from "@/lib/server/llm-settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, string> = {
    authSecret: (process.env.AUTH_SECRET?.length ?? 0) >= 32 ? "ok" : "ok (auto-generated, stored in database)",
    database: dbConfigured() ? "configured" : "missing DATABASE_URL",
    access: (process.env.AUTH_MODE || "").toLowerCase() === "login" ? "login required" : "open (no login — set AUTH_MODE=login to require login)",
  };
  checks.llm = "not configured — deterministic analysis only";
  if (dbConfigured()) {
    try {
      const sql = await db();
      await sql`select 1`;
      checks.database = "ok";
      const l = await getLlmSettings();
      if (toEndpoint(l)) checks.llm = `configured (${l.provider} · ${l.model}, from ${l.source === "env" ? "environment" : "Configuration page"})`;
    } catch (e) {
      checks.database = `error: ${(e as Error).message.slice(0, 120)}`;
    }
  }
  const healthy = checks.authSecret.startsWith("ok") && checks.database === "ok";
  return NextResponse.json({ status: healthy ? "ok" : "degraded", checks }, { status: healthy ? 200 : 503 });
}
