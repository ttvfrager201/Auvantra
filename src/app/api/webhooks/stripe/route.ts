import { paidSubscriptionPlan } from "@/lib/billing-paid-plan";
import type Stripe from "stripe";
import { billingPlans, stripeClient } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";
import { readWorkflowBody } from "@/lib/workflows/http";
import { z } from "zod";
export const runtime = "nodejs";
function iso(seconds: number | null | undefined) {
  return seconds == null ? null : new Date(seconds * 1000).toISOString();
}
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY)
    return Response.json(
      { error: "Billing delivery is not configured." },
      { status: 503 },
    );
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(
      await readWorkflowBody(request, 1000000),
      request.headers.get("stripe-signature") || "",
      secret,
    );
  } catch {
    return Response.json(
      { error: "Invalid billing signature or payload." },
      { status: 400 },
    );
  }
  try {
    const stripe = stripeClient(),
      database = workerDatabase();
    let subscriptionId: string | undefined;
    if (["charge.succeeded", "charge.updated"].includes(event.type)) {
      const charge = await stripe.charges.retrieve(
        (event.data.object as Stripe.Charge).id,
        { expand: ["balance_transaction"] },
      );
      const customer =
        typeof charge.customer === "string"
          ? charge.customer
          : charge.customer?.id;
      const transaction =
        typeof charge.balance_transaction === "object"
          ? charge.balance_transaction
          : null;
      if (customer && transaction) {
        const linked = await database
          .from("subscriptions")
          .select("organization_id")
          .eq("stripe_customer_id", customer)
          .maybeSingle();
        if (linked.error || !linked.data) throw new Error("Unlinked payment");
        const saved = await database.from("provider_cost_events").upsert(
          {
            organization_id: linked.data.organization_id,
            event_key: `stripe-fee:${transaction.id}`,
            category: "stripe",
            provider: "stripe",
            quantity: 1,
            cost_usd:
              transaction.currency === "usd" ? transaction.fee / 100 : null,
            cost_status:
              transaction.currency === "usd" ? "verified" : "unknown",
            policy_version: "stripe-balance-transaction-v1",
            created_at: iso(transaction.created),
          },
          { onConflict: "organization_id,event_key", ignoreDuplicates: true },
        );
        if (saved.error) throw saved.error;
      }
    }
    if (event.type.startsWith("customer.subscription."))
      subscriptionId = (event.data.object as Stripe.Subscription).id;
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = await stripe.checkout.sessions.retrieve(
        (event.data.object as Stripe.Checkout.Session).id,
      );
      subscriptionId =
        typeof session.subscription === "string"
          ? session.subscription
          : session.subscription?.id;
    }
    if (
      [
        "invoice.paid",
        "invoice.payment_failed",
        "invoice.finalized",
        "invoice.voided",
      ].includes(event.type)
    ) {
      // Retrieve current invoice so a delayed failed event cannot overwrite a paid invoice.
      const invoice = await stripe.invoices.retrieve(
        (event.data.object as Stripe.Invoice).id,
      );
      const customer =
        typeof invoice.customer === "string"
          ? invoice.customer
          : invoice.customer?.id;
      const linked = await database
        .from("subscriptions")
        .select("organization_id")
        .eq("stripe_customer_id", customer)
        .maybeSingle();
      if (linked.error || !linked.data) throw new Error("Unlinked invoice");
      const saved = await database.from("billing_invoices").upsert({
        id: invoice.id,
        organization_id: linked.data.organization_id,
        stripe_customer_id: customer,
        status: invoice.status || "unknown",
        currency: invoice.currency,
        amount_paid: invoice.amount_paid,
        hosted_invoice_url: invoice.hosted_invoice_url,
        invoice_pdf: invoice.invoice_pdf,
        period_start: iso(invoice.period_start),
        period_end: iso(invoice.period_end),
        created_at: iso(invoice.created),
      });
      if (saved.error) throw saved.error;
      const sub = invoice.parent?.subscription_details?.subscription;
      subscriptionId = typeof sub === "string" ? sub : sub?.id;
    }
    if (subscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      if (subscription.items.data.length !== 1)
        throw new Error("Unexpected subscription items");
      const item = subscription.items.data[0];
      const plan = Object.entries(billingPlans()).find(
        ([, p]) => p.price && p.price === item.price.id,
      )?.[0];
      if (!plan) throw new Error("Unconfigured price");
      const customer =
        typeof subscription.customer === "string"
          ? subscription.customer
          : subscription.customer.id;
      const paid = await paidSubscriptionPlan(stripe, subscription);
      const { error } = await database.rpc("ai_sync_billing_state", {
        p_org: z.uuid().parse(subscription.metadata.organization_id),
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
        p_event: event.id,
        p_created: event.created,
      });
      if (error) throw error;
    }
    return Response.json({ received: true });
  } catch {
    console.error("billing_sync_failed", {
      eventId: event.id,
      type: event.type,
    });
    return Response.json(
      { error: "Billing update could not be persisted; delivery can retry." },
      { status: 503 },
    );
  }
}
