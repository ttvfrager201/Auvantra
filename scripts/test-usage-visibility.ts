import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowance,
  usageBlocksTask,
  type WorkspaceUsage,
} from "../src/lib/usage-visibility";
import { firstTask } from "../src/lib/first-task";
const base: WorkspaceUsage = {
  currentPlan: "starter",
  active: true,
  enforced: true,
  canManageBilling: true,
  periodEnd: "2026-12-08",
  limits: { chatMessages: 300, workflowRuns: 50, workCredits: 1000 },
  usage: [],
};
test("remaining credits subtract consumed and reserved work", () => {
  const data = {
    ...base,
    usage: [{ kind: "work_credits", amount: 700, reserved: 100 }],
  };
  assert.deepEqual(allowance(data, "work_credits", 1000), {
    used: 700,
    reserved: 100,
    remaining: 200,
    limit: 1000,
  });
});
test("a fully reserved credit allowance blocks both chat and jobs", () => {
  const data = {
    ...base,
    usage: [{ kind: "work_credits", amount: 900, reserved: 100 }],
  };
  assert.equal(usageBlocksTask(data, "chat"), true);
  assert.equal(usageBlocksTask(data, "job"), true);
});
test("exhausted messages do not block a job with available workflow runs", () => {
  const data = {
    ...base,
    usage: [{ kind: "chat_messages", amount: 300, reserved: 0 }],
  };
  assert.equal(usageBlocksTask(data, "chat"), true);
  assert.equal(usageBlocksTask(data, "job"), false);
});
test("exhausted workflow runs do not block chat", () => {
  const data = {
    ...base,
    usage: [{ kind: "workflow_runs", amount: 50, reserved: 0 }],
  };
  assert.equal(usageBlocksTask(data, "job"), true);
  assert.equal(usageBlocksTask(data, "chat"), false);
});
test("canceled or expired subscription cannot start work", () => {
  assert.equal(usageBlocksTask({ ...base, active: false }, "job"), true);
  assert.equal(usageBlocksTask({ ...base, active: false }, "chat"), true);
});
test("observed overrun never displays negative remaining credits", () => {
  assert.equal(
    allowance(
      {
        ...base,
        usage: [{ kind: "work_credits", amount: 1100, reserved: 20 }],
      },
      "work_credits",
      1000,
    ).remaining,
    0,
  );
});
test("unknown usage is not misrepresented as an exhausted allowance", () => {
  assert.equal(usageBlocksTask(null, "chat"), false);
});
test("explicit unbilled development mode does not block work", () => {
  assert.equal(
    usageBlocksTask({ ...base, active: false, enforced: false }, "job"),
    false,
  );
});
for (const [slug, name] of [
  ["gmail", "Gmail"],
  ["monday", "Monday.com"],
  ["googlesheets", "Google Sheets"],
  ["github", "GitHub"],
  ["googlecalendar", "Google Calendar"],
  ["notion", "Notion"],
]) {
  test(`${name}: first job is bounded and explicitly prohibits changes`, () => {
    const draft = firstTask({ slug, name });
    assert.match(draft, /Do not/);
    assert.match(draft, /(?:up to 5|one Google spreadsheet)/);
    assert.ok(draft.length < 300);
  });
}
