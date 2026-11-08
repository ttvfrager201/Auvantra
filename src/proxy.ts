import { NextResponse, type NextRequest } from "next/server";
import { runtimeRole } from "./lib/deployment";
import { updateSession } from "@/lib/supabase/proxy";
export async function proxy(request: NextRequest) {
  const role = runtimeRole();
  const path = request.nextUrl.pathname;
  const api = path === "/api" || path.startsWith("/api/");
  const unsubscribe = path.startsWith("/unsubscribe/");
  if (unsubscribe) return NextResponse.next();
  // The API backend refreshes its own sessions; preserve its Set-Cookie headers.
  if (role === "frontend" && api) return NextResponse.next();
  if (path === "/health" || path.startsWith("/health/"))
    return NextResponse.next();
  if (role === "backend" && !api && process.env.APP_URL) {
    const target = new URL(path + request.nextUrl.search, process.env.APP_URL);
    if (target.origin !== request.nextUrl.origin)
      return NextResponse.redirect(target);
  }
  return updateSession(request);
}
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
