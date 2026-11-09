import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { provisionWorkspace } from "@/lib/supabase/workspace";
/** Token-hash confirmation works even when the email opens in another browser. */
export async function GET(request: NextRequest) {
  const origin = new URL(process.env.APP_URL || request.url).origin;
  const token_hash = request.nextUrl.searchParams.get("token_hash");
  const type = request.nextUrl.searchParams.get("type");
  if (
    token_hash &&
    (type === "email" || type === "signup" || type === "magiclink")
  ) {
    const client = await createClient();
    const { data, error } = await client.auth.verifyOtp({ token_hash, type });
    if (!error && data.user) {
      try {
        await provisionWorkspace(client, data.user);
      } catch {
        return NextResponse.redirect(origin + "/onboarding");
      }
      return NextResponse.redirect(origin + "/dashboard");
    }
  }
  return NextResponse.redirect(
    origin +
      (type === "magiclink"
        ? "/login?error=magic-link"
        : "/login?error=confirmation"),
  );
}
