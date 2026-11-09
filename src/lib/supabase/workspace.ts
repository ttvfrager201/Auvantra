import {
  billingStage as stage,
  billingQueryError,
} from "../billing-diagnostics";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { AppError } from "../security";
export type Membership = { organization_id: string; role: "owner" | "member" };
export async function findMembership(
  client: SupabaseClient,
  userId: string,
): Promise<Membership | null> {
  const data = await stage(
    "organization_membership",
    async () => {
      const result = await client
        .from("organization_members")
        .select("organization_id,role")
        .eq("user_id", userId)
        .limit(1)
        .maybeSingle();
      if (result.error)
        throw billingQueryError(
          "Could not load your workspace. Please try again.",
          result.error,
        );
      return result.data;
    },
    {
      source: "database",
      operation: "public.organization_members SELECT organization_id,role",
    },
  );
  if (data && !["owner", "member"].includes(data.role))
    throw new AppError("Workspace role is invalid.", 403);
  return data;
}
export function businessName(
  user: Pick<User, "user_metadata">,
  override?: string,
) {
  const value = override ?? user.user_metadata?.business;
  return typeof value === "string" && value.trim().length >= 2
    ? value.trim().slice(0, 100)
    : "My business";
}
/** User-scoped RPC; database auth.uid() supplies ownership, never user metadata. */
export async function provisionWorkspace(
  client: SupabaseClient,
  user: User,
  name?: string,
) {
  const existing = await findMembership(client, user.id);
  if (existing) return existing;
  const { error } = await client.rpc("create_workspace", {
    workspace_name: businessName(user, name),
  });
  // A concurrent request may have created the unique owner workspace first.
  if (error && error.code !== "23505")
    throw new AppError(
      "Your account is ready, but workspace setup failed. Sign in again to retry.",
      503,
    );
  const membership = await findMembership(client, user.id);
  if (!membership)
    throw new AppError("Workspace setup is incomplete. Please try again.", 503);
  return membership;
}
