import { test } from "node:test";
import assert from "node:assert/strict";
import { liveTestIdentity } from "../scripts/lib/live-test-identity";
test("live verification fails closed without an explicit workspace, user and employee", () => {
  assert.throws(() => liveTestIdentity({}), /AGENTOS_TEST_ORG_ID/);
  const env = {
    AGENTOS_TEST_ORG_ID: "20000000-0000-4000-8000-000000000001",
    AGENTOS_TEST_USER_ID: "10000000-0000-4000-8000-000000000001",
    AGENTOS_TEST_EMPLOYEE_ID: "30000000-0000-4000-8000-000000000001",
  };
  assert.equal(liveTestIdentity(env).orgId, env.AGENTOS_TEST_ORG_ID);
  assert.throws(
    () => liveTestIdentity({ ...env, AGENTOS_TEST_USER_ID: "newest-customer" }),
    /AGENTOS_TEST_USER_ID/,
  );
});
