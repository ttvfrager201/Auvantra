import assert from "node:assert/strict";
import { test } from "node:test";
import { reusableRead, readReuseContext } from "../src/lib/jobs/read-reuse";
import { tickJob } from "../src/lib/jobs/engine";
import { recoveryFixture } from "./support/agent-recovery-fixture";
import {
  DEFAULT_EMPLOYEE_TOOL_LIMIT,
  MAX_EMPLOYEE_TOOL_LIMIT,
} from "../src/lib/employee-limits";
import type { Action } from "../src/lib/workflows/schema";
import type { JobStep } from "../src/lib/jobs/schema";
const now = Date.now();
function action(toolkit = "gmail"): Action {
  return {
    toolkit,
    tool: `${toolkit.toUpperCase()}_LIST_RECORDS`,
    accountId: `${toolkit}-account`,
    version: "v1",
    args: { limit: 5, query: "requested records" },
    write: false,
    approval: false,
  };
}
function receipt(a = action()): JobStep {
  return {
    position: 0,
    status: "completed",
    action: a,
    output: {
      successful: true,
      truncated: false,
      checkedAt: new Date(now).toISOString(),
      logId: "read-receipt",
      data: { records: [{ id: "record-1", name: "Requested record" }] },
      evidence: {
        integration: a.toolkit,
        accountId: a.accountId,
        action: a.tool,
        version: a.version,
        write: false,
        checkedAt: new Date(now).toISOString(),
      },
    },
  };
}
for (const app of [
  "gmail",
  "monday",
  "googlesheets",
  "github",
  "slack",
  "hubspot",
]) {
  test(`${app}: an identical complete read reuses its original attributed receipt`, () => {
    const a = action(app),
      saved = receipt(a);
    assert.equal(reusableRead(a, [saved], now), saved);
  });
}
test("writes and approval-required operations are never reused", () => {
  const a = action();
  assert.equal(
    reusableRead({ ...a, write: true }, [receipt(a)], now),
    undefined,
  );
  assert.equal(
    reusableRead({ ...a, approval: true }, [receipt(a)], now),
    undefined,
  );
});
test("failed, incomplete, and truncated results cannot be reused", () => {
  const a = action();
  for (const saved of [
    { ...receipt(a), status: "failed" },
    { ...receipt(a), output: { ...receipt(a).output, successful: false } },
    { ...receipt(a), output: { ...receipt(a).output, truncated: true } },
  ])
    assert.equal(reusableRead(a, [saved], now), undefined);
});
test("account, arguments, version, and provider receipt binding must match", () => {
  const a = action(),
    saved = receipt(a);
  for (const changed of [
    { ...a, accountId: "other-account" },
    { ...a, args: { limit: 6 } },
    { ...a, version: "v2" },
  ])
    assert.equal(reusableRead(changed, [saved], now), undefined);
  const tampered = {
    ...saved,
    output: {
      ...saved.output,
      evidence: { ...saved.output!.evidence!, accountId: "other-account" },
    },
  };
  assert.equal(reusableRead(a, [tampered], now), undefined);
});
test("a write invalidates previous reads, including cross-app effects", () => {
  const a = action();
  const write = {
    ...receipt(action("monday")),
    position: 1,
    action: { ...action("monday"), write: true },
  };
  assert.equal(reusableRead(a, [receipt(a), write], now), undefined);
  const fresh = { ...receipt(a), position: 2 };
  assert.equal(reusableRead(a, [receipt(a), write, fresh], now), fresh);
});
test("stale, future-dated, and undated receipts cannot be reused", () => {
  const a = action();
  for (const checkedAt of [
    new Date(now - 300001).toISOString(),
    new Date(now + 1000).toISOString(),
    undefined,
  ])
    assert.equal(
      reusableRead(
        a,
        [{ ...receipt(a), output: { ...receipt(a).output, checkedAt } }],
        now,
      ),
      undefined,
    );
});
test("read metadata context is bounded and does not duplicate provider data", () => {
  const saved = Array.from({ length: 30 }, (_, position) => ({
    ...receipt(),
    position,
  }));
  const context = readReuseContext(saved);
  assert.equal(context.length, 12);
  assert.equal("data" in context[0], false);
});
test("defaults increase modestly while the explicit employee ceiling remains bounded", () => {
  assert.equal(DEFAULT_EMPLOYEE_TOOL_LIMIT, 8);
  assert.equal(MAX_EMPLOYEE_TOOL_LIMIT, 10);
});
test("a real job tick can reuse a read and finish at its existing tool allowance", async () => {
  const f = recoveryFixture();
  let verified = 0,
    metered = 0;
  f.setExecute(async () => ({
    successful: true,
    logId: "confirmed-read",
    checkedAt: new Date().toISOString(),
    data: {
      contacts: [
        { id: "c1", name: "Contact", email: "contact@example.invalid" },
      ],
    },
  }));
  f.setDecision((context) =>
    context.previousSteps.length < 2
      ? {
          kind: "action",
          explanation: "Read requested contacts",
          step: f.step("CRM_LIST_CONTACTS", { limit: 5 }),
        }
      : { kind: "complete", summary: "Contact records read." },
  );
  f.runtime.employee = async (_user, _id, budget) => {
    assert.ok(
      budget <= 1,
      "A reused read must not request a second app-call allowance",
    );
  };
  f.runtime.meter = async (_user, kind) => {
    if (kind === "tool_calls") metered++;
  };
  f.runtime.verify = async () => {
    verified++;
    return {
      complete: true,
      summary: "The requested contact records were retrieved and verified.",
      positions: [0],
    };
  };
  await tickJob(f.store, f.runtime);
  await tickJob(f.store, f.runtime);
  await tickJob(f.store, f.runtime);
  assert.equal(f.calls.executions, 1);
  assert.equal(f.job.tool_calls, 1);
  assert.equal(metered, 1);
  assert.equal(f.job.status, "completed");
  assert.equal(verified, 1);
});
