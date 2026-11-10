import assert from "node:assert/strict";
import { test } from "node:test";
import { tickJob } from "../src/lib/jobs/engine";
import { recoveryFixture } from "./support/agent-recovery-fixture";

for (const complete of [true, false])
  test(`job at exact step allowance can finalize evidence but cannot execute more (complete=${complete})`, async () => {
    const f = recoveryFixture();
    f.job.definition.limits.steps = 1;
    f.setDecision((context) =>
      context.previousSteps.some((s) => s.status === "completed") && complete
        ? { kind: "complete", summary: "Retrieved requested contacts." }
        : {
            kind: "action",
            explanation: "Read contacts",
            step: f.step("CRM_LIST_CONTACTS", { limit: 5 }),
          },
    );
    await tickJob(f.store, f.runtime);
    assert.equal(f.job.cursor, 1);
    await tickJob(f.store, f.runtime);
    assert.equal(f.calls.executions, 1);
    assert.equal(f.job.status, complete ? "completed" : "blocked");
  });
