import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  workspaceEntitlement,
  effectiveWorkspacePlan,
  PLAN_LIMITS,
} from "../src/lib/billing";
import { reserveAllowance } from "../src/lib/usage-reservations";
import { AppError, rateLimit } from "../src/lib/security";
import { db } from "../src/lib/db";
import type { Viewer } from "../src/lib/types";

const directory = mkdtempSync(path.join(tmpdir(), "billing-enforcement-"));
Object.assign(process.env, {
  NODE_ENV: "production",
  BILLING_ENFORCEMENT: "false",
  AGENTOS_DATA_DIR: directory,
  STRIPE_PRICE_STARTER: "price_starter",
  STRIPE_PRICE_PRO: "price_pro",
  STRIPE_PRICE_BUSINESS: "price_business",
});
after(() => {
  db().close();
  rmSync(directory, { recursive: true, force: true });
});
const viewer = { id: "actor", orgId: "workspace" } as Viewer;
function database(
  plan: string,
  options: {
    status?: string;
    expired?: boolean;
    failure?: boolean;
    quotaFull?: boolean;
  } = {},
) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    from: (table: string) =>
      table === "subscriptions"
        ? {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  error: options.failure ? { message: "offline" } : null,
                  data: {
                    status: options.status || "active",
                    price_id: `price_${plan}`,
                    period_start: "2026-11-01T00:00:00Z",
                    period_end: new Date(
                      Date.now() + (options.expired ? -1000 : 86400000),
                    ).toISOString(),
                  },
                }),
              }),
            }),
          }
        : { upsert: async () => ({ error: null }) },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return options.quotaFull && name === "ai_reserve_allowance"
        ? { error: { message: "USAGE_LIMIT_REACHED" } }
        : { data: "reservation", error: null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}
for (const plan of ["starter", "pro", "business"] as const) {
  test(`${plan}: API uses the paid plan's monthly allowances`, async () => {
    for (const [meter, allowance] of [
      ["chat_messages", PLAN_LIMITS[plan].chatMessages],
      ["workflow_runs", PLAN_LIMITS[plan].workflowRuns],
      ["work_credits", PLAN_LIMITS[plan].workCredits],
    ] as const) {
      const { client, calls } = database(plan);
      await reserveAllowance(client, viewer, meter, "request", 1);
      const reservation = calls.find(
        (call) => call.name === "ai_reserve_allowance",
      )!;
      assert.equal(reservation.args.p_limit, allowance);
      assert.equal(reservation.args.p_org, viewer.orgId);
      assert.equal(reservation.args.p_period, "2026-11-01");
    }
  });
  test(`${plan}: exhausted monthly allowance returns 429`, async () => {
    const { client } = database(plan, { quotaFull: true });
    await assert.rejects(
      reserveAllowance(client, viewer, "chat_messages", "request"),
      (error: unknown) => error instanceof AppError && error.status === 429,
    );
  });
}
for (const options of [
  { status: "canceled" },
  { status: "past_due" },
  { expired: true },
]) {
  test(`invalid paid subscription falls back to Free ${JSON.stringify(options)}`, async () => {
    const { client } = database("starter", options);
    const plan = await workspaceEntitlement(client, viewer);
    assert.equal(plan.plan, "free");
    assert.equal(plan.applications, 1);
    assert.equal(plan.workflowRuns, 25);
  });
}
test("development uses Starter limits when enforcement is enabled", async () => {
  Object.assign(process.env, {
    NODE_ENV: "development",
    BILLING_ENFORCEMENT: "true",
  });
  try {
    const { client } = database("starter");
    const plan = await workspaceEntitlement(client, viewer);
    assert.equal(plan.plan, "starter");
    assert.equal(plan.chatMessages, 300);
    assert.equal(plan.workCredits, 1000);
  } finally {
    Object.assign(process.env, {
      NODE_ENV: "production",
      BILLING_ENFORCEMENT: "false",
    });
  }
});
test("Free is available without a subscription or Stripe prices", () => {
  const plan = effectiveWorkspacePlan(null, new Date("2026-12-31T23:59:59Z"));
  assert.equal(plan.plan, "free");
  assert.equal(plan.periodStart, "2026-12-01");
  assert.equal(plan.periodEnd, "2027-01-01T00:00:00.000Z");
  assert.equal(plan.chatMessages, 10);
  assert.equal(plan.employees, 2);
  assert.equal(plan.members, 1);
  assert.equal(plan.historyDays, 7);
  assert.equal(plan.triggers, 0);
});
test("Free ignores stale paid billing periods", async () => {
  const { client, calls } = database("starter", { expired: true });
  await reserveAllowance(client, viewer, "work_credits", "free-usage", 1);
  const reservation = calls.find(
    (call) => call.name === "ai_reserve_allowance",
  )!;
  assert.equal(reservation.args.p_limit, 250);
  assert.equal(
    reservation.args.p_period,
    new Date().toISOString().slice(0, 7) + "-01",
  );
});
test("Free cannot consume more messages than its allowance", async () => {
  const { client } = database("unknown", { quotaFull: true });
  await assert.rejects(
    reserveAllowance(client, viewer, "chat_messages", "exhausted"),
    (error: unknown) => error instanceof AppError && error.status === 429,
  );
});
test("subscription verification fails closed when the database is unavailable", async () => {
  const { client } = database("starter", { failure: true });
  await assert.rejects(
    workspaceEntitlement(client, viewer),
    (error: unknown) => error instanceof AppError && error.status === 503,
  );
});
test("chat burst limiter accepts five requests and rejects the sixth", () => {
  for (let i = 0; i < 5; i++) rateLimit("gemini-chat:burst", 5);
  assert.throws(
    () => rateLimit("gemini-chat:burst", 5),
    (error: unknown) => error instanceof AppError && error.status === 429,
  );
});
test("burst allowance is isolated by user and endpoint", () => {
  assert.doesNotThrow(() => rateLimit("gemini-chat:another-user", 5));
  assert.doesNotThrow(() => rateLimit("jobs:burst", 60));
});
test("burst limiter releases capacity at the window boundary", () => {
  rateLimit("window-boundary", 1);
  assert.throws(() => rateLimit("window-boundary", 1));
  db()
    .prepare("update rate_limits set reset_at=? where key=?")
    .run(Date.now(), "window-boundary");
  assert.doesNotThrow(() => rateLimit("window-boundary", 1));
});
