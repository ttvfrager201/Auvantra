import assert from "node:assert/strict";
import { test } from "node:test";
import type Stripe from "stripe";
import { paidSubscriptionPlan } from "../src/lib/billing-paid-plan";

process.env.STRIPE_PRICE_STARTER = "price_starter";
process.env.STRIPE_PRICE_PRO = "price_pro";
process.env.STRIPE_PRICE_BUSINESS = "price_business";
const now = Math.floor(Date.now() / 1000);
function line(
  plan: string,
  amount: number,
  start = now - 1000,
  end = now + 1000,
) {
  return {
    amount,
    parent: { subscription_item_details: { subscription: "sub" } },
    pricing: { price_details: { price: `price_${plan}` } },
    period: { start, end },
  };
}
function subscription(plan: string, status = "active") {
  return {
    id: "sub",
    status,
    items: {
      data: [
        {
          price: { id: `price_${plan}` },
          current_period_start: now - 1000,
          current_period_end: now + 1000,
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}
function stripe(
  invoices: {
    status: string;
    lines: ReturnType<typeof line>[];
    paginated?: boolean;
  }[],
) {
  return {
    invoices: {
      list: (params: { subscription: string; status: string }) => {
        assert.equal(params.subscription, "sub");
        assert.equal(params.status, "paid");
        return (async function* () {
          for (const [index, invoice] of invoices.entries())
            yield {
              id: String(index),
              status: invoice.status,
              lines: {
                has_more: !!invoice.paginated,
                data: invoice.paginated ? [] : invoice.lines,
              },
            };
        })();
      },
      listLineItems: (id: string) => ({
        autoPagingToArray: async () => invoices[Number(id)].lines,
      }),
    },
  } as unknown as Stripe;
}

test("deferred Starter to Business change retains the paid Starter allowance", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([{ status: "paid", lines: [line("starter", 1900)] }]),
    subscription("business"),
  );
  assert.equal(paid.plan, "starter");
  assert.equal(paid.price, "price_starter");
});
test("open upgrade invoice cannot grant Pro", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([
      { status: "open", lines: [line("pro", 2000)] },
      { status: "paid", lines: [line("starter", 1900)] },
    ]),
    subscription("pro"),
  );
  assert.equal(paid.plan, "starter");
});
test("a paid prorated upgrade grants Business", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([
      {
        status: "paid",
        lines: [line("starter", -1800), line("business", 9800)],
      },
      { status: "paid", lines: [line("starter", 1900)] },
    ]),
    subscription("business"),
  );
  assert.equal(paid.plan, "business");
});
test("a negative credit line is not evidence of a paid upgrade", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([
      {
        status: "paid",
        lines: [line("business", -9900), line("starter", 1900)],
      },
    ]),
    subscription("business"),
  );
  assert.equal(paid.plan, "starter");
});
test("a scheduled downgrade keeps the currently selected paid tier", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([{ status: "paid", lines: [line("business", 9900)] }]),
    subscription("business"),
  );
  assert.equal(paid.plan, "business");
});
test("an immediate downgrade cannot retain higher allowances", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([{ status: "paid", lines: [line("business", 9900)] }]),
    subscription("starter"),
  );
  assert.equal(paid.plan, "starter");
});
test("an expired invoice cannot grant access to a new cycle", async () => {
  await assert.rejects(
    paidSubscriptionPlan(
      stripe([
        {
          status: "paid",
          lines: [line("business", 9900, now - 2000, now - 1)],
        },
      ]),
      subscription("business"),
    ),
    /payment has not been verified/,
  );
});
test("future invoice coverage cannot grant early access", async () => {
  await assert.rejects(
    paidSubscriptionPlan(
      stripe([
        {
          status: "paid",
          lines: [line("business", 9900, now + 100, now + 1000)],
        },
      ]),
      subscription("business"),
    ),
  );
});
test("an invoice line for a different subscription cannot grant access", async () => {
  const unrelated = line("business", 9900);
  unrelated.parent.subscription_item_details.subscription = "other";
  await assert.rejects(
    paidSubscriptionPlan(
      stripe([{ status: "paid", lines: [unrelated] }]),
      subscription("business"),
    ),
  );
});
test("paginated paid invoice lines are inspected", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([{ status: "paid", lines: [line("pro", 3900)], paginated: true }]),
    subscription("pro"),
  );
  assert.equal(paid.plan, "pro");
});
test("canceled subscriptions still synchronize without a paid invoice", async () => {
  const paid = await paidSubscriptionPlan(
    stripe([]),
    subscription("starter", "canceled"),
  );
  assert.equal(paid.plan, "starter");
});
test("provider errors cannot grant access", async () => {
  const failing = {
    invoices: {
      list: () => {
        throw new Error("Stripe unavailable");
      },
    },
  } as unknown as Stripe;
  await assert.rejects(
    paidSubscriptionPlan(failing, subscription("business")),
    /Stripe unavailable/,
  );
});
