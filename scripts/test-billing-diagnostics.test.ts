import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import Stripe from "stripe";

const directory = mkdtempSync(path.join(tmpdir(), "billing-diagnostics-test-"));
const symbol = Symbol.for("auvantra.billing.diagnostics.test");
const fixtureGlobal = globalThis as unknown as Record<symbol, unknown>;
const privateText =
  "sk_live_secret cus_private user@example.invalid access_token=private SQL value";
const org = "11111111-1111-4111-8111-111111111111";
const now = Math.floor(Date.now() / 1000);
const envNames = [
  "STRIPE_SECRET_KEY",
  "STRIPE_PRICE_STARTER",
  "STRIPE_PRICE_PRO",
  "STRIPE_PRICE_BUSINESS",
];
const previous = Object.fromEntries(
  envNames.map((name) => [name, process.env[name]]),
);
let GET: (request: Request) => Promise<Response>;
let state: ReturnType<typeof fixture>;
function fixture(fail = "", code = "42703") {
  const scoped: string[] = [];
  const dbError = {
    code,
    message: privateText,
    details: privateText,
    hint: privateText,
  };
  const database = {
    from(table: string) {
      let selection = "";
      return {
        select(value: string) {
          selection = value;
          return this;
        },
        eq(name: string, value: string) {
          assert.equal(name, "organization_id");
          assert.equal(value, org);
          scoped.push(value);
          return this;
        },
        order() {
          return this;
        },
        async maybeSingle() {
          const step =
            selection === "stripe_customer_id"
              ? "subscription_lookup"
              : "subscription_read";
          return {
            error: fail === step ? dbError : null,
            data:
              step === "subscription_lookup"
                ? fail.startsWith("stripe") ||
                  fail === "subscription_sync_database" ||
                  fail === "subscription_periods"
                  ? { stripe_customer_id: "cus_private" }
                  : null
                : { status: "inactive", plan_id: null, period_start: null },
          };
        },
        async limit() {
          assert.equal(table, "billing_invoices");
          return {
            data: [],
            error: fail === "billing_invoices" ? dbError : null,
          };
        },
      };
    },
    async rpc(name: string, args: Record<string, unknown>) {
      assert.equal(args.p_org, org);
      scoped.push(String(args.p_org));
      return {
        data: [],
        error:
          fail === name ||
          (fail === "subscription_sync_database" &&
            name === "ai_sync_billing_state")
            ? dbError
            : null,
      };
    },
  };
  const stripe = {
    subscriptions: {
      async list() {
        if (fail === "stripe_subscriptions")
          throw new Stripe.errors.StripeInvalidRequestError({
            message: privateText,
            code: "resource_missing",
            statusCode: 404,
          });
        return {
          has_more: false,
          data: [
            {
              id: "sub_private",
              status: "active",
              metadata: { organization_id: org },
              items: {
                data: [
                  {
                    price: { id: "price_starter" },
                    current_period_start:
                      fail === "subscription_periods" ? undefined : now - 100,
                    current_period_end: now + 3600,
                  },
                ],
              },
            },
          ],
        };
      },
    },
    invoices: {
      list() {
        return {
          async *[Symbol.asyncIterator]() {
            if (fail === "stripe_paid_invoices")
              throw new Stripe.errors.StripePermissionError({
                message: privateText,
                code: "permission_denied",
              });
            yield {
              status: "paid",
              lines: {
                has_more: false,
                data: [
                  {
                    amount: 1900,
                    parent: {
                      subscription_item_details: {
                        subscription: "sub_private",
                      },
                    },
                    pricing: { price_details: { price: "price_starter" } },
                    period: { start: now - 100, end: now + 3600 },
                  },
                ],
              },
            };
          },
        };
      },
    },
  };
  return {
    fail,
    privateText,
    org,
    database,
    stripe,
    scoped,
    ownerRequired: false,
  };
}
before(async () => {
  Object.assign(process.env, {
    STRIPE_SECRET_KEY: "sk_test_local_only",
    STRIPE_PRICE_STARTER: "price_starter",
    STRIPE_PRICE_PRO: "price_pro",
    STRIPE_PRICE_BUSINESS: "price_business",
  });
  symlinkSync(
    path.join(process.cwd(), "node_modules"),
    path.join(directory, "node_modules"),
    "dir",
  );
  const outfile = path.join(directory, "route.cjs");
  await build({
    entryPoints: [path.resolve("src/app/api/billing/route.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    packages: "external",
    logLevel: "silent",
    plugins: [
      {
        name: "local-read-only-fixtures",
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            if (args.path === "@/lib/auth")
              return { path: "auth", namespace: "fixture" };
            if (args.path === "@/lib/workflows/services")
              return { path: "database", namespace: "fixture" };
            if (
              args.path === "@/lib/billing" ||
              (args.path === "./billing" &&
                /billing-(?:sync|paid-plan)\.ts$/.test(args.importer))
            )
              return { path: "billing", namespace: "fixture" };
            if (args.path.startsWith("@/"))
              return { path: path.resolve("src", args.path.slice(2)) + ".ts" };
            return undefined;
          });
          api.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => {
            const access =
              "globalThis[Symbol.for('auvantra.billing.diagnostics.test')]";
            let contents = "";
            if (args.path === "auth")
              contents = `import { AppError } from ${JSON.stringify(path.resolve("src/lib/security.ts"))}; export { AppError }; export const rateLimit=()=>{}; export const requireViewer=async (owner)=>{const s=${access}; s.ownerRequired=owner; if(s.fail==='authentication') throw new AppError('Please sign in to continue.',401); return {id:'private-user',orgId:s.org,role:'owner'};};`;
            if (args.path === "database")
              contents = `export const workerDatabase=()=>${access}.database;`;
            if (args.path === "billing")
              contents = `import {billingPlans as realPlans} from ${JSON.stringify(path.resolve("src/lib/billing.ts"))}; export { PLAN_LIMITS,safeBillingUrl,effectiveWorkspacePlan } from ${JSON.stringify(path.resolve("src/lib/billing.ts"))}; export const stripeClient=()=>${access}.stripe; export const billingPlans=()=>{if(${access}.fail==='billing_plans') throw new TypeError(${access}.privateText);return realPlans();};`;
            return { contents, loader: "js", resolveDir: process.cwd() };
          });
        },
      },
    ],
  });
  GET = createRequire(path.resolve("package.json"))(outfile).GET;
});
after(() => {
  delete fixtureGlobal[symbol];
  for (const name of envNames) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
  rmSync(directory, { recursive: true, force: true });
});
async function run(fail = "", code = "42703") {
  state = fixture(fail, code);
  fixtureGlobal[symbol] = state;
  const logs: string[] = [],
    originalError = console.error,
    originalInfo = console.info;
  console.error = (value) => {
    logs.push(String(value));
  };
  console.info = (value) => {
    logs.push(String(value));
  };
  try {
    const response = await GET(
      new Request("https://auvantra.com/api/billing", {
        headers: {
          cookie: "session=private-cookie",
          authorization: "Bearer private-token",
          "x-railway-request-id": "yAtyDW2CT_KWHUXtHn5Ytg",
        },
      }),
    );
    return {
      response,
      logs: logs.map((value) => JSON.parse(value)),
      raw: logs.join("\n"),
    };
  } finally {
    console.error = originalError;
    console.info = originalInfo;
  }
}
test("authenticated billing GET returns real scoped data and a unique request ID", async () => {
  const result = await run();
  assert.equal(result.response.status, 200);
  assert.equal(state.ownerRequired, true);
  const body = await result.response.json();
  assert.equal(body.subscription.status, "inactive");
  assert.equal(body.plans.length, 4);
  assert.equal(body.currentPlan, "free");
  assert.equal(body.currentLimits.workCredits, 250);
  assert.ok(state.scoped.length >= 4);
  assert.ok(state.scoped.every((value) => value === org));
  const id = result.response.headers.get("x-auvantra-request-id");
  assert.match(id!, /^[a-f0-9-]{36}$/);
  assert.equal(result.logs[0].event, "billing_request_succeeded");
  assert.equal(result.logs[0].requestId, id);
  assert.notEqual(
    (await run()).response.headers.get("x-auvantra-request-id"),
    id,
  );
});
for (const [stage, code, source] of [
  ["subscription_lookup", "42501", "database"],
  ["subscription_read", "42703", "database"],
  ["ai_usage_snapshot", "PGRST202", "database"],
  ["billing_invoices", "42P01", "database"],
  ["stripe_subscriptions", "resource_missing", "stripe"],
  ["stripe_paid_invoices", "permission_denied", "stripe"],
  ["subscription_sync_database", "P0001", "database"],
  ["billing_plans", undefined, "application"],
  ["subscription_periods", undefined, "application"],
] as const)
  test(`billing failure identifies ${stage}, preserves error codes, and fails closed`, async () => {
    const result = await run(stage, code);
    assert.equal(result.response.status, 503);
    const entry = result.logs.find(
      (value) => value.event === "billing_request_failed",
    );
    assert.equal(entry.stage, stage);
    assert.equal(entry.source, source);
    assert.equal(entry.code, code);
    assert.equal(
      entry.requestId,
      result.response.headers.get("x-auvantra-request-id"),
    );
    assert.equal(entry.edgeRequestId, "yAtyDW2CT_KWHUXtHn5Ytg");
    assert.ok(entry.exceptionName);
    assert.ok(entry.message);
    if (source === "database") assert.ok(entry.operation.startsWith("public."));
    const body = await result.response.json();
    assert.ok(body.error);
    assert.equal(body.subscription, undefined);
    assert.equal(body.usage, undefined);
    if (source !== "database")
      assert.deepEqual(body, {
        error: "Billing is unavailable. No subscription change is confirmed.",
      });
    for (const value of [
      privateText,
      "sk_live_secret",
      "cus_private",
      "sub_private",
      "user@example.invalid",
      "private-token",
      "private-cookie",
      org,
    ])
      assert.equal(result.raw.includes(value), false);
  });
test("authentication failure remains 401 and does not access billing tables", async () => {
  const result = await run("authentication");
  assert.equal(result.response.status, 401);
  assert.equal(state.scoped.length, 0);
  assert.equal(result.logs[0].stage, "authentication");
  assert.deepEqual(await result.response.json(), {
    error: "Please sign in to continue.",
  });
});

test("a credential-shaped provider code is discarded rather than logged", async () => {
  const result = await run("subscription_read", "sk_live_secret");
  assert.equal(result.response.status, 503);
  assert.equal(result.logs[0].code, undefined);
  assert.equal(result.raw.includes("sk_live_secret"), false);
  assert.equal(result.raw.includes(privateText), false);
});
