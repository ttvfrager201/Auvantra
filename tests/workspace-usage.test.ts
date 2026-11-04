import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { WorkspaceUsage } from "../src/lib/workspace-usage";
import Stripe from "stripe";
test("workspace allowances are atomic, idempotent, isolated and independent of billable results", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const usage = new WorkspaceUsage(database);
    usage.record("org", "model_requests", "call-1", 1, 1);
    usage.record("org", "model_requests", "call-1", 1, 1);
    assert.throws(
      () => usage.record("org", "model_requests", "call-2", 1, 1),
      /allowance/,
    );
    usage.record("other", "model_requests", "call-2", 1, 1);
    assert.deepEqual(
      usage.snapshot("org").map((r) => ({ ...r })),
      [{ kind: "model_requests", amount: 1 }],
    );
    usage.record("org", "verified_operations", "receipt-1");
    usage.record("org", "verified_operations", "receipt-1");
    assert.equal(
      usage.snapshot("org").find((r) => r.kind === "verified_operations")!
        .amount,
      1,
    );
    assert.throws(
      () => usage.record("org", "tokens", "invalid", -1),
      /Invalid/,
    );
  } finally {
    database.close();
  }
});
test("Stripe delivery signatures reject forgery and stale payloads without making any payment requests", () => {
  const stripe = new Stripe("sk_test_fixture_no_network");
  const payload = JSON.stringify({
    id: "evt_test",
    type: "customer.subscription.updated",
    data: { object: {} },
  });
  const secret = "whsec_test_fixture";
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal(
    stripe.webhooks.constructEvent(payload, header, secret).id,
    "evt_test",
  );
  assert.throws(() =>
    stripe.webhooks.constructEvent(payload + " ", header, secret),
  );
  const stale = stripe.webhooks.generateTestHeaderString({
    payload,
    secret,
    timestamp: Math.floor(Date.now() / 1000) - 1000,
  });
  assert.throws(
    () => stripe.webhooks.constructEvent(payload, stale, secret),
    /tolerance/,
  );
});

test("observed model tokens are isolated and idempotent and unconfigured costs stay unknown", async () => {
  const { recordModelUsage } = await import("../src/lib/workspace-usage");
  const database = new DatabaseSync(":memory:");
  try {
    const model = "gemini-test-unpriced";
    recordModelUsage(database, "org", "request:1", model, {
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      thoughtsTokenCount: 5,
      totalTokenCount: 125,
    });
    recordModelUsage(database, "org", "request:1", model, {
      totalTokenCount: 125,
    });
    const row = database
      .prepare("SELECT * FROM workspace_model_usage WHERE org_id=?")
      .get("org")!;
    assert.equal(row.tokens_in, 100);
    assert.equal(row.total_tokens, 125);
    assert.equal(row.estimated_cost_usd, null);
    assert.equal(new WorkspaceUsage(database).snapshot("org")[0].amount, 125);
    assert.equal(new WorkspaceUsage(database).snapshot("other").length, 0);
  } finally {
    database.close();
  }
});
