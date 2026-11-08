import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimeRole, backendOrigin } from "../src/lib/deployment";
import { deploymentProblems } from "../src/lib/deployment-validation";
const frontend = {
  NODE_ENV: "production",
  AUVANTRA_RUNTIME_ROLE: "frontend",
  APP_URL: "https://app.example.com",
  AUVANTRA_BACKEND_ORIGIN: "https://api.example.com",
  SUPABASE_URL: "https://project.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "public",
};
test("Vercel selects frontend mode and cannot select a persistent runtime", () => {
  assert.equal(runtimeRole({ VERCEL: "1" }), "frontend");
  assert.throws(() =>
    runtimeRole({ VERCEL: "1", AUVANTRA_RUNTIME_ROLE: "backend" }),
  );
  assert.throws(() => runtimeRole({ AUVANTRA_RUNTIME_ROLE: "typo" }));
});
test("frontend validation does not require provider or service-role keys", () => {
  assert.deepEqual(deploymentProblems(frontend), []);
});
test("frontend refuses misplaced private provider credentials", () => {
  assert.match(
    deploymentProblems({
      ...frontend,
      STRIPE_SECRET_KEY: "sk_test_not_real",
    }).join("\n"),
    /Remove STRIPE_SECRET_KEY/,
  );
});
test("backend origin cannot contain userinfo, a path, a query, or an insecure public origin", () => {
  for (const value of [
    "https://u:p@api.example.com",
    "https://api.example.com/api",
    "https://api.example.com?token=secret",
    "https://api.example.com#secret",
    "http://api.example.com",
  ])
    assert.throws(() =>
      backendOrigin({ ...frontend, AUVANTRA_BACKEND_ORIGIN: value }),
    );
});
test("frontend cannot accidentally proxy its API back to itself", () => {
  assert.throws(() =>
    backendOrigin({ ...frontend, AUVANTRA_BACKEND_ORIGIN: frontend.APP_URL }),
  );
});
test("missing backend origin fails closed on Vercel", () => {
  assert.throws(() => backendOrigin({ VERCEL: "1" }));
});
test("loopback HTTP is allowed only for development or explicit local acceptance tests", () => {
  assert.throws(() =>
    backendOrigin({
      ...frontend,
      AUVANTRA_BACKEND_ORIGIN: "http://127.0.0.1:4321",
    }),
  );
  assert.equal(
    backendOrigin({
      ...frontend,
      AUVANTRA_BACKEND_ORIGIN: "http://127.0.0.1:4321",
      AUVANTRA_DEPLOYMENT_TEST: "true",
    }),
    "http://127.0.0.1:4321",
  );
});
test("standalone and backend never enable an outbound rewrite", () => {
  assert.equal(backendOrigin({}), null);
  assert.equal(backendOrigin({ AUVANTRA_RUNTIME_ROLE: "backend" }), null);
});
test("backend configuration requires persistent storage and production billing enforcement", () => {
  const issues = deploymentProblems({
    NODE_ENV: "production",
    AUVANTRA_RUNTIME_ROLE: "backend",
    APP_URL: "https://app.example.com",
    AGENTOS_DATA_DIR: "/tmp/data",
  });
  assert.ok(issues.some((x) => x.includes("persistent-volume")));
  assert.ok(issues.some((x) => x.includes("BILLING_ENFORCEMENT")));
  assert.ok(issues.some((x) => x.includes("SUPABASE_SERVICE_ROLE_KEY")));
});
test("live charges need explicit authorization and paid launch cannot silently use test keys", () => {
  assert.ok(
    deploymentProblems({
      AUVANTRA_RUNTIME_ROLE: "backend",
      STRIPE_SECRET_KEY: "sk_live_not_real",
    }).some((x) => x.includes("STRIPE_LIVE_AUTHORIZED")),
  );
  assert.ok(
    deploymentProblems({
      AUVANTRA_RUNTIME_ROLE: "backend",
      STRIPE_SECRET_KEY: "sk_test_not_real",
      AUVANTRA_REQUIRE_LIVE_BILLING: "true",
    }).some((x) => x.includes("test payments")),
  );
});
