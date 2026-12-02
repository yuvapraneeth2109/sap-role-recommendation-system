import "server-only";
import { db } from "./db";

export async function audit(actor: string, action: string, entity: string, entityId: string | null, details: Record<string, unknown> = {}) {
  const sql = await db();
  await sql`insert into audit_log (actor, action, entity, entity_id, details) values (${actor}, ${action}, ${entity}, ${entityId}, ${sql.json(details as never)})`;
}
