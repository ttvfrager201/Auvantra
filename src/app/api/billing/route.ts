import { requireViewer, AppError, rateLimit } from "@/lib/auth";
import { workerDatabase } from "@/lib/workflows/services";
import { db } from "@/lib/db";
import { WorkspaceUsage } from "@/lib/workspace-usage";
import { billingPlans, stripeClient, safeBillingUrl } from "@/lib/billing";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { readWorkflowBody } from "@/lib/workflows/http";
import { z } from "zod";
export const runtime = "nodejs";
function failure(error: unknown) {
  return Response.json(
    {
      error:
        error instanceof AppError
          ? error.message
          : "Billing is unavailable. No subscription change is confirmed.",
    },
    {
      status:
        error instanceof AppError
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : 503,
    },
  );
}
export async function GET() {
  try {
    const user = await requireViewer(true);
    const { data, error } = await workerDatabase()
      .from("subscriptions")
      .select("status,price_id,period_end")
      .eq("organization_id", user.orgId)
      .maybeSingle();
    if (error) throw new AppError("Could not verify the subscription.", 503);
    return Response.json(
      {
        subscription: data,
        configured: !!process.env.STRIPE_SECRET_KEY,
        enforced: process.env.BILLING_ENFORCEMENT === "true",
        usage: new WorkspaceUsage(db()).snapshot(user.orgId),
        plans: Object.entries(billingPlans())
          .filter(([, p]) => p.price)
          .map(([name, p]) => ({
            name,
            modelRequests: p.modelRequests,
            toolCalls: p.toolCalls,
          })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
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
        plan: z.enum(["starter", "growth"]).optional(),
        key: z.uuid(),
      })
      .parse(JSON.parse(await readWorkflowBody(request, 2000)));
    const database = workerDatabase(),
      stripe = stripeClient();
    const origin = new URL(process.env.APP_URL || "").origin;
    const returnUrl = origin + "/dashboard/settings";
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
    if (input.action === "portal") {
      const session = await stripe.billingPortal.sessions.create(
        { customer, return_url: returnUrl },
        { idempotencyKey: `portal:${user.orgId}:${input.key}` },
      );
      return Response.json({
        url: safeBillingUrl(session.url, "billing.stripe.com"),
      });
    }
    if (
      saved?.stripe_subscription_id &&
      !["canceled", "incomplete_expired"].includes(saved.status)
    )
      throw new AppError(
        "Manage the existing subscription in the billing portal.",
        409,
      );
    const price = input.plan && billingPlans()[input.plan].price;
    if (!price)
      throw new AppError("Choose a configured subscription plan.", 400);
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
      throw new AppError(
        "An existing subscription must be managed in the billing portal.",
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
