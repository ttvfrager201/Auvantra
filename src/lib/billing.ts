import Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import type { UsageKind } from "./workspace-usage";
import { WorkspaceUsage } from "./workspace-usage";
import { db } from "./db";
import { AppError } from "./security";
export function stripeClient() {
  if (!process.env.STRIPE_SECRET_KEY)
    throw new AppError("Billing is not configured on this deployment.", 503);
  return new Stripe(process.env.STRIPE_SECRET_KEY, {
    maxNetworkRetries: 0,
    timeout: 15000,
  });
}
export function billingPlans() {
  return {
    starter: {
      price: process.env.STRIPE_PRICE_STARTER,
      modelRequests: 10000,
      toolCalls: 10000,
    },
    growth: {
      price: process.env.STRIPE_PRICE_GROWTH,
      modelRequests: 50000,
      toolCalls: 50000,
    },
  };
}
export async function workspaceEntitlement(
  database: SupabaseClient,
  user: Viewer,
) {
  if (process.env.BILLING_ENFORCEMENT !== "true")
    return {
      plan: "development",
      modelRequests: Number.MAX_SAFE_INTEGER,
      toolCalls: Number.MAX_SAFE_INTEGER,
    };
  const { data, error } = await database
    .from("subscriptions")
    .select("status,price_id,period_end")
    .eq("organization_id", user.orgId)
    .maybeSingle();
  if (error)
    throw new AppError(
      "Subscription verification is unavailable. Your work is saved.",
      503,
    );
  const plan = Object.entries(billingPlans()).find(
    ([, plan]) => plan.price && plan.price === data?.price_id,
  );
  if (
    !plan ||
    !["active", "trialing"].includes(data?.status || "") ||
    !data?.period_end ||
    Date.parse(data.period_end) <= Date.now()
  )
    throw new AppError(
      "An active subscription is required. Open Billing & usage to continue.",
      402,
    );
  return { plan: plan[0], ...plan[1] };
}
export async function meterWorkspace(
  database: SupabaseClient,
  user: Viewer,
  kind: UsageKind,
  key: string,
  amount = 1,
) {
  const plan = await workspaceEntitlement(database, user);
  const limit =
    kind === "model_requests"
      ? plan.modelRequests
      : kind === "tool_calls"
        ? plan.toolCalls
        : Number.MAX_SAFE_INTEGER;
  try {
    new WorkspaceUsage(db()).record(user.orgId, kind, key, amount, limit);
  } catch (error) {
    throw new AppError(
      error instanceof Error
        ? error.message
        : "Usage accounting is unavailable.",
      429,
    );
  }
}
export function safeBillingUrl(
  url: string | null,
  host: "checkout.stripe.com" | "billing.stripe.com",
) {
  if (
    !url ||
    new URL(url).protocol !== "https:" ||
    new URL(url).hostname !== host
  )
    throw new AppError(
      "The billing provider did not return a verified destination.",
      503,
    );
  return url;
}
