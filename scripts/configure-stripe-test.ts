/** Explicit test-only provisioning. Prints public Price IDs, never credentials. */
import Stripe from "stripe";
import { PLAN_LIMITS } from "../src/lib/billing";
async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key?.startsWith("sk_test_"))
    throw new Error(
      "Set a Stripe TEST secret key. This command rejects live keys.",
    );
  const stripe = new Stripe(key);
  for (const plan of ["starter", "pro", "business"] as const) {
    const product = await stripe.products.create(
      {
        name: `Auvantra ${plan[0].toUpperCase() + plan.slice(1)}`,
        metadata: { auvantra_plan: plan },
      },
      { idempotencyKey: `auvantra-product-${plan}-v1` },
    );
    const lookup = `auvantra_${plan}_monthly_usd_v1`;
    const existing = await stripe.prices.list({
      lookup_keys: [lookup],
      active: true,
      limit: 2,
    });
    if (existing.data.length > 1)
      throw new Error(`Duplicate price lookup: ${plan}`);
    const price =
      existing.data[0] ||
      (await stripe.prices.create(
        {
          product: product.id,
          currency: "usd",
          unit_amount: PLAN_LIMITS[plan].priceCents,
          recurring: { interval: "month" },
          lookup_key: lookup,
        },
        { idempotencyKey: `auvantra-price-${plan}-v1` },
      ));
    if (
      price.livemode ||
      price.unit_amount !== PLAN_LIMITS[plan].priceCents ||
      price.recurring?.interval !== "month" ||
      price.currency !== "usd"
    )
      throw new Error(`Price validation failed: ${plan}`);
    console.log(`STRIPE_PRICE_${plan.toUpperCase()}=${price.id}`);
  }
  const configurations = await stripe.billingPortal.configurations.list({
    active: true,
    is_default: true,
    limit: 1,
  });
  const configuration = process.env.STRIPE_PORTAL_CONFIGURATION
    ? await stripe.billingPortal.configurations.retrieve(
        process.env.STRIPE_PORTAL_CONFIGURATION,
      )
    : configurations.data[0];
  if (!configuration)
    throw new Error(
      "Configure a Stripe billing portal before enabling plan changes.",
    );
  await stripe.billingPortal.configurations.update(configuration.id, {
    features: { subscription_update: { proration_behavior: "always_invoice" } },
  });
  console.log(
    "Portal upgrades invoice immediately. Register /api/webhooks/stripe and set its signing secret.",
  );
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Stripe test setup failed",
  );
  process.exitCode = 1;
});
