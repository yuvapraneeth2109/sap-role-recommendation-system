import "server-only";
import { randomBytes } from "node:crypto";
import { db } from "./db";

// Session signing secret: AUTH_SECRET from the environment if set (>= 32 chars), otherwise a
// random 48-byte secret generated once and stored in the database. No manual setup required.

const g = globalThis as unknown as { __authSecret?: Promise<Uint8Array> };

async function load(): Promise<Uint8Array> {
  const env = process.env.AUTH_SECRET;
  if (env && env.length >= 32) return new TextEncoder().encode(env);
  const sql = await db();
  await sql`insert into app_secrets (key, value) values ('auth_secret', ${randomBytes(48).toString("base64")}) on conflict (key) do nothing`;
  const [row] = await sql`select value from app_secrets where key = 'auth_secret'`;
  return new TextEncoder().encode(row.value as string);
}

export function authSecret(): Promise<Uint8Array> {
  if (!g.__authSecret) {
    g.__authSecret = load().catch((e) => {
      g.__authSecret = undefined;
      throw e;
    });
  }
  return g.__authSecret;
}
