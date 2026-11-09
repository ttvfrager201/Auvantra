import {
  billingStage as stage,
  billingQueryError,
} from "./billing-diagnostics";
import "server-only";
import { runtimeRole } from "./deployment";
import { cache } from "react";
import { cookies } from "next/headers";
import { createClient } from "./supabase/server";
import { findMembership, provisionWorkspace } from "./supabase/workspace";
import { ensureDemoWorkspace } from "./db";
import { AppError } from "./security";
import type { Viewer } from "./types";
export { AppError, digest, rateLimit } from "./security";

/** Authoritative verification with Supabase, including account revocation. */
export const identity = cache(async () => {
  const client = await stage("authentication_client", () => createClient(), {
    source: "authentication",
  });
  return stage(
    "authentication_user",
    async () => {
      const {
        data: { user },
        error,
      } = await client.auth.getUser();
      if (error && (!error.status || error.status >= 500))
        throw billingQueryError(
          "Sign-in service is unavailable. Please try again.",
          error,
          "authentication",
        );
      return user;
    },
    { source: "authentication", operation: "Supabase auth.getUser" },
  );
});
export const viewer = cache(async (): Promise<Viewer | null> => {
  const user = await identity();
  if (!user) return null;
  const client = await stage("organization_client", () => createClient(), {
    source: "authentication",
  });
  const membership = await findMembership(client, user.id);
  if (!membership) return null;
  const organization = await stage(
    "organization_lookup",
    async () => {
      const { data, error } = await client
        .from("organizations")
        .select("id,name,owner_id")
        .eq("id", membership.organization_id)
        .single();
      if (error || !data)
        throw billingQueryError("Could not load your workspace.", error);
      return data;
    },
    {
      source: "database",
      operation: "public.organizations SELECT id,name,owner_id",
    },
  );
  const name =
    typeof user.user_metadata?.name === "string"
      ? user.user_metadata.name.slice(0, 80)
      : user.email?.split("@")[0] || "Team member";
  const result: Viewer = {
    id: user.id,
    orgId: organization.id,
    email: user.email || "",
    name,
    role: membership.role,
  };
  // Only simulator content is local. Supabase owns identity and membership.
  if (runtimeRole() !== "frontend")
    await stage(
      "workspace_mirror",
      () =>
        ensureDemoWorkspace(result, organization.name, organization.owner_id),
      { source: "sqlite" },
    );
  return result;
});
export async function requireViewer(owner = false) {
  const user = await viewer();
  if (!user) throw new AppError("Please sign in to continue.", 401);
  if (owner && user.role !== "owner")
    throw new AppError("Only workspace owners can do this.", 403);
  return user;
}
export async function signup(
  name: string,
  email: string,
  password: string,
  business: string,
  origin: string,
) {
  const client = await createClient();
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: {
      data: { name, business },
      emailRedirectTo: origin + "/auth/callback",
    },
  });
  if (error)
    throw new AppError(
      error.status === 429
        ? "Too many signup attempts. Please try again later."
        : "Could not create your account. Check your details and try again.",
      error.status === 429 ? 429 : 400,
    );
  if (!data.session) return { confirmationRequired: true };
  if (!data.user) throw new AppError("Could not verify your new account.", 503);
  await provisionWorkspace(client, data.user, business);
  return { confirmationRequired: false };
}
export async function login(email: string, password: string) {
  const client = await createClient();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (error) {
    if (error.code === "email_not_confirmed")
      throw new AppError(
        "Confirm your email before signing in. Check your inbox.",
        401,
      );
    throw new AppError(
      error.status === 429
        ? "Too many sign-in attempts. Please try again later."
        : "Email or password is incorrect.",
      error.status === 429 ? 429 : 401,
    );
  }
  if (!data.user) throw new AppError("Could not verify your account.", 503);
  await provisionWorkspace(client, data.user);
}
/** Send passwordless access only for existing accounts. */
export async function sendMagicLink(email: string, origin: string) {
  const client = await createClient();
  const { error } = await client.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo: origin + "/auth/callback",
    },
  });
  // Keep unknown-account responses indistinguishable from successful requests.
  if (error && error.code !== "otp_disabled" && error.code !== "user_not_found")
    throw new AppError(
      error.status === 429
        ? "Too many link requests. Please try again later."
        : "Could not send your sign-in link. Please try again.",
      error.status === 429 ? 429 : 503,
    );
}
export async function logout() {
  const client = await createClient();
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error) throw new AppError("Could not sign out. Please try again.", 503);
  (await cookies()).delete("agentos_session"); // Remove obsolete local-demo cookies.
}
export async function setupWorkspace(name: string) {
  const user = await identity();
  if (!user) throw new AppError("Please sign in first.", 401);
  return provisionWorkspace(await createClient(), user, name);
}
