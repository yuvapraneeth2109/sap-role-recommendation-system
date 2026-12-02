import "server-only";
import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { HttpError } from "./db";

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Wraps a route handler: consistent JSON errors, no stack traces leaked to clients. */
export function route<C>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (e) {
      if (e instanceof HttpError) return NextResponse.json({ error: e.message, details: e.details ?? null }, { status: e.status });
      if (e instanceof ZodError)
        return NextResponse.json({ error: "Invalid request", details: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 400 });
      console.error("[api] unhandled error", e);
      const msg = e instanceof Error ? e.message : String(e);
      const friendly = /ECONNREFUSED|ENOTFOUND|getaddrinfo|password authentication|connect_timeout/i.test(msg)
        ? "Database connection failed. Check DATABASE_URL in Vercel → Settings → Environment Variables."
        : "Unexpected server error. The error has been logged.";
      return NextResponse.json({ error: friendly }, { status: 500 });
    }
  };
}

export async function body<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    throw new HttpError(400, "Request body must be JSON");
  }
  return schema.parse(json);
}

export const ok = (data: unknown, init?: ResponseInit) => NextResponse.json(data, init);
