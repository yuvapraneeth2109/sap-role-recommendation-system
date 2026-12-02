import { NextResponse, type NextRequest } from "next/server";
import { loginRequired, SESSION_COOKIE } from "./lib/session";

// Fast gate only: no cookie -> login page / 401. The token itself is cryptographically
// verified on the server (layout + every API handler) where the signing secret is available.

const PUBLIC = ["/login", "/api/auth/login", "/api/auth/logout", "/api/health", "/api/cron/"];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (!loginRequired()) {
    // Open access: no login page at all.
    if (pathname === "/login" || pathname === "/change-password") return NextResponse.redirect(new URL("/", req.url));
    return NextResponse.next();
  }
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p))) return NextResponse.next();
  if (req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
