/** Read authoritative Stripe state and repair existing linked subscriptions.
 * No Checkout sessions, charges, cancellations or provider mutations are made.
 */
import { createClient } from "@supabase/supabase-js";
import { billingPlans, stripeClient } from "../src/lib/billing";
async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key)
    throw new Error("Supabase service configuration is missing.");
  const database = createClient(url, key, { auth: { persistSession: false } }),
    stripe = stripeClient();
  let offset = 0,
    count = 0;
  for (;;) {
    const rows = await database
      .from("subscriptions")
      .select("organization_id,stripe_subscription_id")
      .not("stripe_subscription_id", "is", null)
      .order("organization_id")
      .range(offset, offset + 99);
    if (rows.error)
      throw new Error("Could not read subscription reconciliation batch.");
    for (const row of rows.data || []) {
      const sub = await stripe.subscriptions.retrieve(
        row.stripe_subscription_id,
      );
      if (
        sub.metadata.organization_id !== row.organization_id ||
        sub.items.data.length !== 1
      )
        throw new Error(
          "Subscription reconciliation identity or item mismatch.",
        );
      const item = sub.items.data[0],
        plan = Object.entries(billingPlans()).find(
          ([, p]) => p.price && p.price === item.price.id,
        )?.[0];
      if (!plan) throw new Error("Subscription uses an unconfigured price.");
      const iso = (n: number | null) =>
        n === null ? null : new Date(n * 1000).toISOString();
      const result = await database.rpc("ai_sync_billing_state", {
        p_org: row.organization_id,
        p_customer:
          typeof sub.customer === "string" ? sub.customer : sub.customer.id,
        p_subscription: sub.id,
        p_status: sub.status,
        p_price: item.price.id,
        p_plan: plan,
        p_start: iso(item.current_period_start),
        p_end: iso(item.current_period_end),
        p_trial_end: iso(sub.trial_end),
        p_cancel: sub.cancel_at_period_end,
        p_canceled: iso(sub.canceled_at),
        p_event: `reconcile:${sub.id}:${crypto.randomUUID()}`,
        p_created: Math.floor(Date.now() / 1000),
      });
      if (result.error)
        throw new Error("Subscription reconciliation could not be persisted.");
      count++;
    }
    if ((rows.data?.length || 0) < 100) break;
    offset += 100;
  }
  console.log(
    `Reconciled ${count} subscription records from Stripe. No Stripe billing mutations made.`,
  );
}
main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Subscription reconciliation failed.",
  );
  process.exitCode = 1;
});
