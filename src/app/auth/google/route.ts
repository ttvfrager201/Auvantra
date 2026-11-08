import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const origin = new URL(process.env.APP_URL || request.url).origin;
  try {
    const client = await createClient();
    const { data, error } = await client.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: origin + "/auth/callback",
        skipBrowserRedirect: true,
      },
    });
    if (!error && data.url) {
      const response = NextResponse.redirect(data.url);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
  } catch {
    // Keep configuration and provider errors out of the public redirect URL.
  }
  return NextResponse.redirect(origin + "/login?error=oauth");
}
