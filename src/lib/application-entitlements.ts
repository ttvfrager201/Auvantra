import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import { connectedIntegrations } from "./integrations";
import { AppError } from "./security";
export async function assertApplicationAccess(
  database: SupabaseClient,
  user: Viewer,
  slug: string,
) {
  const connected = await connectedIntegrations(user);
  const { error } = await database.rpc("ai_assert_app_access", {
    p_org: user.orgId,
    p_slug: slug,
    p_connected: connected.connected,
  });
  if (error)
    throw new AppError(
      error.message.includes("subscription limit")
        ? error.message
        : "Application entitlement verification is unavailable.",
      error.message.includes("subscription limit") ? 402 : 503,
    );
}
