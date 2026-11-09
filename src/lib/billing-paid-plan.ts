import { billingStage } from "./billing-diagnostics";
import type Stripe from "stripe";
import { billingPlans, type PlanId } from "./billing";
import { AppError } from "./security";

// Subscription prices can change before Stripe collects an upgrade invoice.
// Access follows a paid invoice line, never an unpaid selected price.
async function readPaidSubscriptionPlan(
  stripe: Stripe,
  subscription: Stripe.Subscription,
) {
  const plans = Object.entries(billingPlans());
  const now = Math.floor(Date.now() / 1000);
  let checked = 0;
  for await (const invoice of stripe.invoices.list({
    subscription: subscription.id,
    status: "paid",
    limit: 100,
  })) {
    if (++checked > 100) break;
    if (invoice.status !== "paid") continue;
    const lines = invoice.lines.has_more
      ? await stripe.invoices
          .listLineItems(invoice.id, { limit: 100 })
          .autoPagingToArray({ limit: 1000 })
      : invoice.lines.data;
    for (const line of lines) {
      const linked = line.parent?.subscription_item_details?.subscription;
      if (
        linked !== subscription.id ||
        line.amount < 0 ||
        line.period.start > now
      )
        continue;
      const price = line.pricing?.price_details?.price;
      const paid = plans.find(([, plan]) => plan.price && plan.price === price);
      if (!paid) continue;
      // A paid invoice from a previous cycle cannot extend this cycle's access.
      if (line.period.end <= now) continue;
      const selected = plans.find(
        ([, plan]) => plan.price === subscription.items.data[0]?.price.id,
      );
      const effective =
        selected && selected[1].priceCents <= paid[1].priceCents
          ? selected
          : paid;
      return {
        plan: effective[0] as PlanId,
        price: effective[1].price!,
        start: Math.min(
          line.period.start,
          subscription.items.data[0].current_period_start,
        ),
        end: Math.min(
          line.period.end,
          subscription.items.data[0].current_period_end,
        ),
      };
    }
  }
  // Non-active subscriptions still need cancellation/failure state persisted.
  if (subscription.status !== "active") {
    const item = subscription.items.data[0];
    const selected = plans.find(
      ([, plan]) => plan.price && plan.price === item?.price.id,
    );
    if (selected)
      return {
        plan: selected[0] as PlanId,
        price: item.price.id,
        start: item.current_period_start,
        end: item.current_period_end,
      };
  }
  throw new AppError(
    "Subscription payment has not been verified. Complete payment in Manage billing.",
    503,
  );
}

export async function paidSubscriptionPlan(
  stripe: Stripe,
  subscription: Stripe.Subscription,
) {
  return billingStage(
    "stripe_paid_invoices",
    () => readPaidSubscriptionPlan(stripe, subscription),
    {
      source: "stripe",
      operation: "Stripe GET /v1/invoices; optional /v1/invoices/:id/lines",
    },
  );
}
