import {
  billingStage as stage,
  billingQueryError,
  createBillingTrace,
  withBillingTrace,
  logBillingFailure,
  logBillingSuccess,
} from "@/lib/billing-diagnostics";
import { reconcileBillingAccount } from "@/lib/billing-sync";
import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { workerDatabase } from "@/lib/workflows/services";
import {
  billingPlans,
  stripeClient,
  safeBillingUrl,
  PLAN_LIMITS,
} from "@/lib/billing";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { readWorkflowBody } from "@/lib/workflows/http";
import { z } from "zod";
export const runtime = "nodejs";
function failure(error: unknown, requestId?: string) {
  return Response.json(
    {
      error:
        error instanceof AppError
          ? error.message
          : "Billing is unavailable. No subscription change is confirmed.",
    },
    {
      headers: requestId
        ? {
            "Cache-Control": "private, no-store",
            "x-auvantra-request-id": requestId,
          }
        : undefined,
      status:
        error instanceof AppError
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : 503,
    },
  );
}
export async function GET(request: Request) {
  const trace = createBillingTrace(request);
  return withBillingTrace(trace, async () => {
    try {
      const user = await stage("authentication", () => requireViewer(true), {
        source: "authentication",
      });
      const database = await stage("database_client", () => workerDatabase(), {
        source: "database",
      });
      const account = await stage(
        "subscription_lookup",
        async () => {
          const result = await database
            .from("subscriptions")
            .select("stripe_customer_id")
            .eq("organization_id", user.orgId)
            .maybeSingle();
          if (result.error)
            throw billingQueryError(
              "Could not verify billing account.",
              result.error,
            );
          return result.data;
        },
        {
          source: "database",
          operation: "public.subscriptions SELECT stripe_customer_id",
        },
      );
      const reconciled =
        account?.stripe_customer_id && process.env.STRIPE_SECRET_KEY
          ? await stage("subscription_synchronization", () =>
              reconcileBillingAccount(
                database,
                user.orgId,
                account.stripe_customer_id,
              ),
            )
          : null;
      const subscription = await stage(
        "subscription_read",
        async () => {
          const result = await database
            .from("subscriptions")
            .select(
              "status,price_id,plan_id,period_start,period_end,trial_started_at,trial_end,cancel_at_period_end,canceled_at",
            )
            .eq("organization_id", user.orgId)
            .maybeSingle();
          if (result.error)
            throw billingQueryError(
              "Could not verify the subscription.",
              result.error,
            );
          return result.data;
        },
        {
          source: "database",
          operation:
            "public.subscriptions SELECT status,price_id,plan_id,period_start,period_end,trial_started_at,trial_end,cancel_at_period_end,canceled_at",
        },
      );
      const periodStart = await stage(
        "usage_period",
        () =>
          subscription?.period_start?.slice(0, 10) ||
          new Date().toISOString().slice(0, 7) + "-01",
      );
      const usage = await stage(
        "ai_usage_snapshot",
        async () => {
          const result = await database.rpc("ai_usage_snapshot", {
            p_org: user.orgId,
            p_period: periodStart,
          });
          if (result.error)
            throw billingQueryError(
              "Could not load workspace usage.",
              result.error,
            );
          return result.data || [];
        },
        {
          source: "database",
          operation: "public.ai_usage_snapshot(uuid,date)",
        },
      );
      const invoices = await stage(
        "billing_invoices",
        async () => {
          const result = await database
            .from("billing_invoices")
            .select(
              "id,status,currency,amount_paid,hosted_invoice_url,invoice_pdf,created_at",
            )
            .eq("organization_id", user.orgId)
            .order("created_at", { ascending: false })
            .limit(24);
          if (result.error)
            throw billingQueryError(
              "Could not load invoice history.",
              result.error,
            );
          return result.data || [];
        },
        {
          source: "database",
          operation:
            "public.billing_invoices SELECT id,status,currency,amount_paid,hosted_invoice_url,invoice_pdf,created_at",
        },
      );
      const plans = await stage("billing_plans", () =>
        Object.entries(billingPlans()).map(([name, plan]) => ({
          name,
          ...plan,
        })),
      );
      const response = await stage("response_serialization", () =>
        Response.json(
          {
            subscription,
            pendingPlan: reconciled?.pendingPlan || null,
            configured: !!process.env.STRIPE_SECRET_KEY,
            enforced:
              process.env.NODE_ENV === "production" ||
              process.env.BILLING_ENFORCEMENT === "true",
            currentPlan:
              subscription?.plan_id && subscription.plan_id in PLAN_LIMITS
                ? subscription.plan_id
                : null,
            currentLimits:
              PLAN_LIMITS[subscription?.plan_id as keyof typeof PLAN_LIMITS] ||
              null,
            usage,
            periodStart,
            invoices,
            plans,
          },
          {
            headers: {
              "Cache-Control": "no-store",
              "x-auvantra-request-id": trace.requestId,
            },
          },
        ),
      );
      logBillingSuccess();
      return response;
    } catch (error) {
      const response = failure(error, trace.requestId);
      logBillingFailure(trace, error, response.status);
      return response;
    }
  });
}
export async function POST(request: Request) {
  try {
    if (!trustedRequestOrigin(request, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const user = await requireViewer(true);
    rateLimit("billing:" + user.id, 10);
    const input = z
      .object({
        action: z.enum(["checkout", "portal"]),
        plan: z.enum(["starter", "pro", "business"]).optional(),
        key: z.uuid(),
      })
      .parse(JSON.parse(await readWorkflowBody(request, 2000)));
    const database = workerDatabase(),
      stripe = stripeClient();
    const origin = new URL(process.env.APP_URL || "").origin;
    const returnUrl = origin + "/dashboard/billing";
    const { data: saved, error } = await database
      .from("subscriptions")
      .select("stripe_customer_id,stripe_subscription_id,status")
      .eq("organization_id", user.orgId)
      .maybeSingle();
    if (error) throw new AppError("Could not verify billing account.", 503);
    let customer = saved?.stripe_customer_id;
    if (!customer) {
      customer = (
        await stripe.customers.create(
          { email: user.email, metadata: { organization_id: user.orgId } },
          { idempotencyKey: "agentos-customer:" + user.orgId },
        )
      ).id;
      const result = await database
        .from("subscriptions")
        .upsert(
          { organization_id: user.orgId, stripe_customer_id: customer },
          { onConflict: "organization_id" },
        );
      if (result.error)
        throw new AppError(
          "Could not save the billing account. No payment was requested.",
          503,
        );
    }
    const openPortal = async () => {
      const configuration = process.env.STRIPE_PORTAL_CONFIGURATION
        ? await stripe.billingPortal.configurations.retrieve(
            process.env.STRIPE_PORTAL_CONFIGURATION,
          )
        : (
            await stripe.billingPortal.configurations.list({
              active: true,
              is_default: true,
              limit: 1,
            })
          ).data[0];
      if (
        !configuration ||
        (configuration.features.subscription_update.enabled &&
          configuration.features.subscription_update.proration_behavior !==
            "always_invoice")
      )
        throw new AppError(
          "Billing plan changes are unavailable until immediate upgrade invoicing is configured.",
          503,
        );
      const session = await stripe.billingPortal.sessions.create(
        {
          customer,
          return_url: returnUrl,
          configuration: configuration.id,
        },
        { idempotencyKey: `portal:${user.orgId}:${input.key}` },
      );
      return Response.json({
        url: safeBillingUrl(session.url, "billing.stripe.com"),
      });
    };
    if (input.action === "portal") return await openPortal();
    if (
      saved?.stripe_subscription_id &&
      !["canceled", "incomplete_expired"].includes(saved.status)
    )
      return await openPortal();
    const price = input.plan && billingPlans()[input.plan].price;
    if (!price)
      throw new AppError("Choose a configured subscription plan.", 400);
    const current = await stripe.subscriptions.list({
      customer,
      status: "all",
      limit: 100,
    });
    if (
      current.has_more ||
      current.data.some(
        (s) => !["canceled", "incomplete_expired"].includes(s.status),
      )
    )
      return await openPortal();
    // A durable one-hour reservation shares a single Stripe idempotency key
    // across concurrent clicks, retries and multiple browser tabs.
    const reservation = await database.rpc("ai_reserve_checkout", {
      p_org: user.orgId,
      p_customer: customer,
      p_price: price,
      p_key: input.key,
    });
    if (reservation.error || !reservation.data)
      throw new AppError(
        "A checkout is already pending or billing could not reserve this request. Try the billing portal or retry the same plan.",
        409,
      );

    const session = await stripe.checkout.sessions.create(
      {
        mode: "subscription",
        expires_at: Number(reservation.data.expires),
        customer,
        line_items: [{ price, quantity: 1 }],
        client_reference_id: user.orgId,
        subscription_data: { metadata: { organization_id: user.orgId } },
        success_url: returnUrl + "?billing=updated",
        cancel_url: returnUrl,
      },
      { idempotencyKey: `checkout:${user.orgId}:${reservation.data.key}` },
    );
    return Response.json({
      url: safeBillingUrl(session.url, "checkout.stripe.com"),
    });
  } catch (error) {
    return failure(error);
  }
}
