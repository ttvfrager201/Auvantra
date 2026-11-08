import { workCreditPolicy } from "./work-credit-policy";
import Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import type { UsageKind } from "./workspace-usage";
import { AppError } from "./security";

export const PLAN_LIMITS = {
  starter: {
    priceCents: 1900,
    chatMessages: 300,
    workflowRuns: 50,
    workCredits: 1000,
    employees: 2,
    applications: 5,
    scheduledWorkflows: 3,
    concurrentJobs: 1,
    triggers: 1,
    members: 1,
    historyDays: 7,
  },
  pro: {
    priceCents: 3900,
    chatMessages: 1200,
    workflowRuns: 200,
    workCredits: 3500,
    employees: 5,
    applications: 20,
    scheduledWorkflows: 15,
    concurrentJobs: 2,
    triggers: 10,
    members: 2,
    historyDays: 30,
  },
  business: {
    priceCents: 9900,
    chatMessages: 4000,
    workflowRuns: 750,
    workCredits: 12000,
    employees: 15,
    applications: Number.MAX_SAFE_INTEGER,
    scheduledWorkflows: 50,
    concurrentJobs: 4,
    triggers: 50,
    members: 5,
    historyDays: 90,
  },
} as const;
export type PlanId = keyof typeof PLAN_LIMITS;
export function stripeClient() {
  if (!process.env.STRIPE_SECRET_KEY)
    throw new AppError("Billing is not configured on this deployment.", 503);
  if (
    /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY) &&
    process.env.STRIPE_LIVE_AUTHORIZED !== "true"
  )
    throw new AppError(
      "Live billing has not been authorized for this deployment.",
      503,
    );
  return new Stripe(process.env.STRIPE_SECRET_KEY, {
    maxNetworkRetries: 0,
    timeout: 15000,
  });
}
export function billingPlans() {
  return {
    starter: {
      price: process.env.STRIPE_PRICE_STARTER,
      ...PLAN_LIMITS.starter,
    },
    pro: { price: process.env.STRIPE_PRICE_PRO, ...PLAN_LIMITS.pro },
    business: {
      price: process.env.STRIPE_PRICE_BUSINESS,
      ...PLAN_LIMITS.business,
    },
  };
}
export async function workspaceEntitlement(
  database: SupabaseClient,
  user: Viewer,
) {
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.BILLING_ENFORCEMENT !== "true"
  )
    return {
      plan: "development",
      periodStart: new Date().toISOString().slice(0, 7) + "-01",
      ...PLAN_LIMITS.business,
    };
  const { data, error } = await database
    .from("subscriptions")
    .select(
      "status,price_id,period_start,period_end,trial_started_at,trial_end",
    )
    .eq("organization_id", user.orgId)
    .maybeSingle();
  if (error)
    throw new AppError(
      "Subscription verification is unavailable. Your work is saved.",
      503,
    );
  const assertMember = async () => {
    const result = await database.rpc("ai_assert_billing_member", {
      p_org: user.orgId,
      p_user: user.id,
    });
    if (result.error)
      throw new AppError(
        result.error.message.includes("member execution limit")
          ? result.error.message
          : "Workspace execution eligibility could not be verified.",
        result.error.message.includes("member execution limit") ? 402 : 503,
      );
  };
  const plan = Object.entries(billingPlans()).find(
    ([, p]) => p.price && p.price === data?.price_id,
  );
  if (
    !plan ||
    data?.status !== "active" ||
    !data?.period_end ||
    Date.parse(data.period_end) <= Date.now()
  )
    throw new AppError(
      "Choose a subscription in Billing & usage to start using Alex and workflows.",
      402,
    );
  await assertMember();
  return {
    plan: plan[0],
    periodStart:
      data.period_start?.slice(0, 10) ||
      new Date().toISOString().slice(0, 7) + "-01",
    ...plan[1],
  };
}
const meterLimit = (
  plan: Awaited<ReturnType<typeof workspaceEntitlement>>,
  kind: UsageKind,
) =>
  kind === "model_requests"
    ? plan.chatMessages
    : kind === "tool_calls"
      ? Number.MAX_SAFE_INTEGER
      : kind === "workflow_runs"
        ? plan.workflowRuns
        : Number.MAX_SAFE_INTEGER;
export async function meterWorkspace(
  database: SupabaseClient,
  user: Viewer,
  kind: UsageKind,
  key: string,
  amount = 1,
) {
  if (kind === "tool_calls") {
    const { reserveAllowance, settleAllowance } =
      await import("./usage-reservations");
    const reservation = await reserveAllowance(
      database,
      user,
      "work_credits",
      key,
      amount * workCreditPolicy().definition.toolCredits,
    );
    const saved = await database.from("provider_cost_events").upsert(
      {
        organization_id: user.orgId,
        event_key: `tool:${key}`,
        category: "integration",
        provider: "composio",
        quantity: amount,
        cost_usd: null,
        cost_status: "unknown",
        policy_version: workCreditPolicy().id,
      },
      { onConflict: "organization_id,event_key", ignoreDuplicates: true },
    );
    if (saved.error)
      throw new AppError("Integration accounting is unavailable.", 503);
    await settleAllowance(
      database,
      reservation,
      amount * workCreditPolicy().definition.toolCredits,
    );
    return;
  }
  const entitlement = await workspaceEntitlement(database, user);
  const meter =
    kind === "model_requests"
      ? "chat_messages"
      : kind === "workflow_runs"
        ? "workflow_runs"
        : "tool_calls";
  const { error } = await database.rpc("ai_meter_usage", {
    p_org: user.orgId,
    p_user: user.id,
    p_meter: meter,
    p_quantity: amount,
    p_period: entitlement.periodStart,
    p_key: key,
    p_limit: meterLimit(entitlement, kind),
    p_policy: "2026-11-08-v1",
  });
  if (error)
    throw new AppError(
      error.message.includes("USAGE_LIMIT_REACHED")
        ? `You've used your ${meter.replaceAll("_", " ")} allowance on ${entitlement.plan}. Upgrade in Billing & usage to continue.`
        : "Usage accounting is unavailable. No work was started.",
      error.message.includes("USAGE_LIMIT_REACHED") ? 429 : 503,
    );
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
