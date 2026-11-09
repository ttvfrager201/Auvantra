import {
  billingStage as stage,
  billingQueryError,
} from "./billing-diagnostics";
import { paidSubscriptionPlan } from "./billing-paid-plan";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { billingPlans, stripeClient } from "./billing";
import { AppError } from "./security";

const iso = (seconds: number | null | undefined) =>
  seconds == null ? null : new Date(seconds * 1000).toISOString();

// Recover missed webhook deliveries using the workspace's saved Stripe customer.
export async function reconcileBillingAccount(
  database: SupabaseClient,
  orgId: string,
  customer: string,
) {
  const stripe = await stage("stripe_client", () => stripeClient(), {
    source: "stripe",
  });
  const observedAt = Math.floor(Date.now() / 1000);
  const subscriptions = await stage(
    "stripe_subscriptions",
    () => stripe.subscriptions.list({ customer, status: "all", limit: 100 }),
    { source: "stripe", operation: "Stripe GET /v1/subscriptions" },
  );
  const current = subscriptions.data.filter(
    (subscription) =>
      !["canceled", "incomplete_expired"].includes(subscription.status),
  );
  if (subscriptions.has_more || current.length > 1)
    throw new AppError(
      "The billing account needs review in the billing portal.",
      409,
    );
  const subscription = current[0] || subscriptions.data[0];
  if (!subscription) return;
  if (
    subscription.metadata.organization_id &&
    subscription.metadata.organization_id !== orgId
  )
    throw new AppError("Billing account does not match this workspace.", 409);
  const item = subscription.items.data[0];
  const plan = await stage(
    "stripe_plan_mapping",
    () =>
      Object.entries(billingPlans()).find(
        ([, value]) => value.price && value.price === item?.price.id,
      )?.[0],
  );
  if (subscription.items.data.length !== 1 || !plan)
    throw new AppError(
      "The purchased plan is not configured on this deployment.",
      503,
    );
  const paid = await paidSubscriptionPlan(stripe, subscription);
  const parameters = await stage("subscription_periods", () => ({
    p_org: orgId,
    p_customer: customer,
    p_subscription: subscription.id,
    p_status: subscription.status,
    p_price: paid.price,
    p_plan: paid.plan,
    p_start: iso(paid.start),
    p_end: iso(paid.end),
    p_trial_end: iso(subscription.trial_end),
    // Stripe portal cancellations can set cancel_at without setting the period-end flag.
    p_cancel:
      subscription.cancel_at_period_end || subscription.cancel_at != null,
    p_canceled: iso(subscription.canceled_at),
    p_event: `reconcile:${randomUUID()}`,
    p_created: observedAt,
  }));
  await stage(
    "subscription_sync_database",
    async () => {
      const result = await database.rpc("ai_sync_billing_state", parameters);
      if (result.error)
        throw billingQueryError(
          "Could not synchronize the purchased subscription.",
          result.error,
        );
    },
    { source: "database", operation: "public.ai_sync_billing_state" },
  );
  return {
    pendingPlan:
      subscription.status === "active" && paid.plan !== plan ? plan : null,
  };
}
