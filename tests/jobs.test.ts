import { test } from "node:test";
import assert from "node:assert/strict";
import { jobInput } from "../src/lib/jobs/schema";
import { compactHistory } from "../src/lib/jobs/context";
const input = {
  objective: "Read connected records and prepare a response",
  employeeId: "30000000-0000-4000-8000-000000000001",
  key: "40000000-0000-4000-8000-000000000001",
};
test("Review starts from an objective and employee without technical steps or additional approvals", () => {
  const job = jobInput.parse(input);
  assert.equal(job.mode, "review");
  assert.equal(job.timing, "once");
  assert.deepEqual(job.scopes, []);
  assert.equal(job.limits.steps, 20);
});
test("Review accepts the explicit empty scopes array sent by the Start form", () => {
  const job = jobInput.parse({
    ...input,
    mode: "review",
    confirmation: false,
    scopes: [],
  });
  assert.equal(job.mode, "review");
  assert.deepEqual(job.scopes, []);
});
test("Autopilot with empty scopes returns an actionable authorization error", () => {
  const parsed = jobInput.safeParse({
    ...input,
    mode: "autopilot",
    confirmation: true,
    scopes: [],
  });
  assert.equal(parsed.success, false);
  if (!parsed.success)
    assert.equal(
      parsed.error.issues[0].message,
      "Confirm an explicit Autopilot scope before Start.",
    );
});
test("Autopilot requires explicit scoped confirmation, and event discovery needs no customer-selected source", () => {
  assert.equal(
    jobInput.safeParse({ ...input, mode: "autopilot" }).success,
    false,
  );
  assert.equal(
    jobInput.safeParse({
      ...input,
      mode: "autopilot",
      confirmation: true,
      scopes: [],
    }).success,
    false,
  );
  assert.equal(jobInput.safeParse({ ...input, timing: "event" }).success, true);
  assert.equal(
    jobInput.safeParse({ ...input, timezone: "not/a/timezone" }).success,
    false,
  );
});
test("Large model context is compact while saved receipts and pagination cursors remain intact", () => {
  const rows = [
    {
      position: 0,
      status: "completed",
      action: { toolkit: "customapp", write: false },
      output: {
        successful: true,
        data: {
          next_cursor: "cursor-real",
          records: Array.from({ length: 100 }, () => ({
            body: "x".repeat(500),
          })),
        },
      },
    },
  ];
  const before = structuredClone(rows);
  const result = compactHistory(rows, 1000);
  assert.ok(JSON.stringify(result).length < 2000);
  assert.deepEqual(rows, before);
  assert.match(JSON.stringify(result), /cursor-real/);
  assert.match(JSON.stringify(result), /contextPartial/);
});
