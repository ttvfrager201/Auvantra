import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { WorkflowStore } from "../src/lib/workflows/store";
import type { Viewer } from "../src/lib/types";

test("seven-day history hides old completed work while preserving pending work and records", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE TABLE organizations(id TEXT PRIMARY KEY); CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE agents(id TEXT PRIMARY KEY);",
    );
    const user = { id: "user", orgId: "org", role: "owner" } as Viewer;
    const employeeId = "11111111-1111-4111-8111-111111111111";
    database.prepare("INSERT INTO organizations VALUES(?)").run(user.orgId);
    database.prepare("INSERT INTO users VALUES(?)").run(user.id);
    database.prepare("INSERT INTO agents VALUES(?)").run(employeeId);
    const present = Date.now();
    let now = present - 10 * 86400000;
    const store = new WorkflowStore(database, () => now);
    const workflow = store.save(user, {
      name: "Review requested records",
      employeeId,
      trigger: "manual",
      steps: [
        {
          name: "Read records",
          employeeId,
          toolkit: "gmail",
          instruction: "Read the requested records",
        },
      ],
    });
    store.state(user, workflow.id, "active");
    const old = store.enqueue(user, workflow.id, "old-completed");
    database
      .prepare("UPDATE wf_runs SET status='completed' WHERE id=?")
      .run(old.id);
    const pending = store.enqueue(user, workflow.id, "old-pending");
    database
      .prepare("UPDATE wf_runs SET status='waiting_approval' WHERE id=?")
      .run(pending.id);
    now = present;
    const recent = store.enqueue(user, workflow.id, "recent");
    const visible = store.snapshot(user, 7);
    const ids = visible.runs.map((run) => (run as { id: string }).id);
    assert.deepEqual(new Set(ids), new Set([pending.id, recent.id]));
    assert.equal(visible.workflows.length, 1);
    assert.equal(visible.audit.length, 0);
    assert.equal(store.snapshot(user, 30).runs.length, 3);
    assert.equal(
      database.prepare("SELECT count(*) AS total FROM wf_runs").get()!.total,
      3,
    );
  } finally {
    database.close();
  }
});
