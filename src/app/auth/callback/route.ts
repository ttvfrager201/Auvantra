import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { provisionWorkspace } from "@/lib/supabase/workspace";
export async function GET(request: NextRequest) {
  const origin = new URL(process.env.APP_URL || request.url).origin;
  const code = request.nextUrl.searchParams.get("code");
  if (code) {
    const client = await createClient();
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      try {
        await provisionWorkspace(client, data.user);
      } catch {
        return NextResponse.redirect(origin + "/onboarding");
      }
      return NextResponse.redirect(origin + "/dashboard");
    }
  }
  return NextResponse.redirect(origin + "/login?error=confirmation");
}
