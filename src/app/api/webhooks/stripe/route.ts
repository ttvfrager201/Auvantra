import { stripeClient } from "@/lib/billing";
import { workerDatabase } from "@/lib/workflows/services";
import { readWorkflowBody } from "@/lib/workflows/http";
import { z } from "zod";
export const runtime = "nodejs";
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !process.env.STRIPE_SECRET_KEY)
    return Response.json(
      { error: "Billing delivery is not configured." },
      { status: 503 },
    );
  const stripe = stripeClient();
  let event;
  try {
    event = stripe.webhooks.constructEvent(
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
  if (
    ![
      "customer.subscription.created",
      "customer.subscription.updated",
      "customer.subscription.deleted",
    ].includes(event.type)
  )
    return Response.json({ received: true });
  try {
    const source = event.data.object as { id: string };
    // Fetch authoritative state: delivery order does not establish current access.
    const subscription = await stripe.subscriptions.retrieve(source.id);
    const orgId = z.uuid().parse(subscription.metadata.organization_id);
    const customer =
      typeof subscription.customer === "string"
        ? subscription.customer
        : subscription.customer.id;
    const items = subscription.items.data;
    if (items.length !== 1) throw new Error("Expected one subscription price.");
    const { error } = await workerDatabase().rpc("ai_sync_subscription", {
      p_org: orgId,
      p_customer: customer,
      p_subscription: subscription.id,
      p_status: subscription.status,
      p_price: items[0].price.id,
      p_period_end: new Date(items[0].current_period_end * 1000).toISOString(),
      p_event: event.id,
      p_created: event.created,
    });
    if (error) throw error;
    return Response.json({ received: true });
  } catch {
    return Response.json(
      {
        error:
          "Subscription update could not be persisted; delivery can retry.",
      },
      { status: 503 },
    );
  }
}
