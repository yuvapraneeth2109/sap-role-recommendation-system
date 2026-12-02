import "server-only";
import postgres from "postgres";
import { SCHEMA_SQL, SCHEMA_VERSION } from "./schema";

// One pooled client per serverless instance. Neon's pooled URL (PgBouncer, transaction mode)
// requires prepare:false.

type Sql = ReturnType<typeof postgres>;

const globalForDb = globalThis as unknown as { __sql?: Sql; __schemaReady?: Promise<void> };

export function dbConfigured(): boolean {
  return !!(process.env.DATABASE_URL || process.env.POSTGRES_URL);
}

export function getSql(): Sql {
  if (!globalForDb.__sql) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new HttpError(503, "DATABASE_URL is not configured. Add a Neon Postgres database in Vercel (see README).");
    const local = /localhost|127\.0\.0\.1/.test(url);
    globalForDb.__sql = postgres(url, {
      max: 5,
      prepare: false,
      idle_timeout: 20,
      connect_timeout: 15,
      ssl: local ? false : "require",
      onnotice: () => {},
      transform: { undefined: null },
    });
  }
  return globalForDb.__sql;
}

/** Creates/upgrades tables once per instance. Idempotent and guarded by an advisory lock. */
export async function db(): Promise<Sql> {
  const sql = getSql();
  if (!globalForDb.__schemaReady) {
    globalForDb.__schemaReady = (async () => {
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(7342101)`;
        await tx.unsafe(SCHEMA_SQL);
        await tx`insert into schema_version (version) values (${SCHEMA_VERSION}) on conflict do nothing`;
      });
    })().catch((e) => {
      globalForDb.__schemaReady = undefined;
      throw e;
    });
  }
  await globalForDb.__schemaReady;
  return sql;
}

export class HttpError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
