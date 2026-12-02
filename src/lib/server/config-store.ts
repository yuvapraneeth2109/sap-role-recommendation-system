import "server-only";
import { DEFAULT_CONFIG, mergeWithDefaults, type AppConfig } from "../engine/config";
import { db } from "./db";

export async function getConfig(): Promise<{ version: number; config: AppConfig; updatedBy: string; updatedAt: string | null }> {
  const sql = await db();
  const rows = await sql`select version, config, updated_by, updated_at from app_config order by version desc limit 1`;
  if (rows.length === 0) {
    const [r] = await sql`insert into app_config (config, updated_by) values (${sql.json(DEFAULT_CONFIG as never)}, 'system') returning version, updated_at`;
    return { version: r.version, config: structuredClone(DEFAULT_CONFIG), updatedBy: "system", updatedAt: r.updated_at };
  }
  return { version: rows[0].version, config: mergeWithDefaults(rows[0].config), updatedBy: rows[0].updated_by, updatedAt: rows[0].updated_at };
}

export async function saveConfig(config: AppConfig, by: string): Promise<number> {
  const sql = await db();
  const [r] = await sql`insert into app_config (config, updated_by) values (${sql.json(config as never)}, ${by}) returning version`;
  return r.version;
}
