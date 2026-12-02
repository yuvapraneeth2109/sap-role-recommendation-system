import { NextResponse } from "next/server";
import { db } from "@/lib/server/db";
import { getConfig } from "@/lib/server/config-store";
import { audit } from "@/lib/server/audit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Daily Vercel Cron (vercel.json). Vercel sends "Authorization: Bearer <CRON_SECRET>".
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sql = await db();
  const { config } = await getConfig();
  const a = await sql`delete from analyses where created_at < now() - ${`${config.retention.analysisDays} days`}::interval returning id`;
  const l = await sql`delete from audit_log where at < now() - ${`${config.retention.auditDays} days`}::interval`;
  const d = await sql`delete from datasets where status = 'loading' and created_at < now() - interval '1 day' returning id`;
  await audit("system", "retention.run", "system", null, { analysesDeleted: a.length, auditDeleted: l.count, abandonedUploads: d.length });
  return NextResponse.json({ analysesDeleted: a.length, auditDeleted: l.count, abandonedUploads: d.length });
}
