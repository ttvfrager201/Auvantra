import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkflowStore, hash } from "../src/lib/workflows/store";
import {
  definitionSchema,
  nextSchedule,
  scheduleSchema,
  type Action,
} from "../src/lib/workflows/schema";
import {
  tick,
  WorkflowFault,
  type WorkflowServices,
} from "../src/lib/workflows/engine";
import type { Viewer } from "../src/lib/types";
function setup(filename = ":memory:") {
  const database = new DatabaseSync(filename);
  database.exec(
    `PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE organizations(id TEXT PRIMARY KEY); INSERT INTO users VALUES('owner'),('other'); INSERT INTO organizations VALUES('org'),('other-org');`,
  );
  let now = Date.UTC(2026, 9, 27, 8, 0);
  const store = new WorkflowStore(database, () => now);
  const user: Viewer = {
    id: "owner",
    orgId: "org",
    role: "owner",
    name: "Owner",
    email: "owner@example.test",
  };
  const other: Viewer = { ...user, id: "other", orgId: "other-org" };
  const employee = randomUUID(),
    second = randomUUID();
  const definition = definitionSchema.parse({
    name: "Read business records",
    purpose: "Safe read-only workflow",
    employeeId: employee,
    trigger: "manual",
    steps: [
      {
        name: "Repositories",
        employeeId: employee,
        toolkit: "github",
        tool: "GITHUB_LIST_REPOSITORIES",
        instruction: "List repositories",
        arguments: { limit: 5 },
      },
    ],
  });
  const calls: { action: Action; employee?: string }[] = [];
  const handoffs: string[] = [];
  const action: Action = {
    tool: "GITHUB_LIST_REPOSITORIES",
    toolkit: "github",
    version: "20261001_00",
    accountId: "acct",
    args: { limit: 5 },
    write: false,
    approval: false,
  };
  const services: WorkflowServices = {
    identity: async () => user,
    employee: async (_u, id) => {
      handoffs.push(id);
    },
    prepare: async (_u, step) => ({
      ...action,
      toolkit: step.toolkit,
      tool: step.tool || action.tool,
    }),
    authorize: async () => {},
    execute: async (_u, a) => {
      calls.push({ action: a });
      return { successful: true, data: [{ name: "real provider fixture" }] };
    },
  };
  function save(input = definition) {
    const w = store.save(user, input);
    store.state(user, w.id, "active");
    return w.id;
  }
  const run = (id: string, key: string = randomUUID()) =>
    store.enqueue(user, id, key);
  const advance = (ms = 130000) => {
    now += ms;
  };
  return {
    database,
    store,
    user,
    other,
    employee,
    second,
    definition,
    calls,
    services,
    action,
    save,
    run,
    advance,
    handoffs,
  };
}
test("manual execution persists actual service results, version, ownership, and idempotency", async () => {
  const f = setup();
  const id = f.save();
  const run = f.run(id, "same-key");
  assert.equal(f.run(id, "same-key").id, run.id);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  const snapshot = f.store.snapshot(f.user);
  assert.equal(snapshot.runs[0].status, "completed");
  assert.equal(f.calls.length, 1);
  assert.equal(snapshot.steps[0].employee_id, f.employee);
  assert.match(String(snapshot.steps[0].output), /real provider fixture/);
  assert.equal(snapshot.runs[0].version, 1);
  assert.equal(snapshot.runs[0].user_id, f.user.id);
});
test("scheduled execution survives scheduler restarts and never duplicates a due slot", async () => {
  const f = setup();
  const id = f.save({
    ...f.definition,
    trigger: "scheduled",
    schedule: scheduleSchema.parse({ kind: "daily", hour: 9 }),
  });
  f.advance(3600000);
  f.store.schedule();
  new WorkflowStore(f.database, f.store.now).schedule();
  assert.equal(f.store.snapshot(f.user).runs.length, 1);
  assert.equal(f.store.snapshot(f.user).runs[0].workflow_id, id);
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 1);
});
test("UTC recurrence supports weekly, monthly, and custom intervals", () => {
  const at = Date.UTC(2026, 9, 27, 10);
  const s = (kind: string, extra = {}) =>
    scheduleSchema.parse({ kind, ...extra });
  assert.equal(
    nextSchedule(s("weekly", { weekday: 5, hour: 9 }), at),
    Date.UTC(2026, 9, 30, 9),
  );
  assert.equal(
    nextSchedule(s("monthly", { day: 2, hour: 9 }), at),
    Date.UTC(2026, 10, 2, 9),
  );
  assert.equal(
    nextSchedule(s("interval", { minutes: 17 }), at),
    at + 17 * 60000,
  );
});
test("cross-app handoffs retain results and enforce each employee", async () => {
  const f = setup();
  const id = f.save({
    ...f.definition,
    steps: [
      ...f.definition.steps,
      {
        ...f.definition.steps[0],
        name: "Drive files",
        employeeId: f.second,
        toolkit: "googledrive",
        tool: "GOOGLEDRIVE_LIST_FILES",
      },
    ],
  });
  let context: unknown;
  const prepare = f.services.prepare;
  f.services.prepare = async (u, s, c, signal) => {
    context = c;
    return prepare(u, s, c, signal);
  };
  f.run(id);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  assert.deepEqual(f.handoffs, [f.employee, f.second]);
  assert.deepEqual(
    f.calls.map((c) => c.action.toolkit),
    ["github", "googledrive"],
  );
  assert.match(JSON.stringify(context), /real provider fixture/);
});
test("missing permission pauses a workflow without dispatching a tool", async () => {
  const f = setup();
  const id = f.save();
  f.run(id);
  f.services.authorize = async () => {
    throw new WorkflowFault("Read-only permission required", false, true);
  };
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.get(f.user, id).status, "paused");
  assert.equal(f.store.snapshot(f.user).runs[0].status, "failed");
});
test("approval binds exact action, persists across restart, and can be consumed only once", async () => {
  const f = setup();
  const id = f.save();
  f.run(id);
  f.services.prepare = async () => ({
    ...f.action,
    write: true,
    approval: true,
  });
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 0);
  const snap = f.store.snapshot(f.user);
  assert.equal(snap.runs[0].status, "waiting_approval");
  const a = snap.approvals[0];
  assert.throws(() => f.store.decide(f.other, String(a.id), true), /not found/);
  const restarted = new WorkflowStore(f.database, f.store.now);
  restarted.decide(f.user, String(a.id), true);
  await tick(restarted, f.services);
  await tick(restarted, f.services);
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.snapshot(f.user).approvals[0].status, "consumed");
  assert.throws(() => restarted.decide(f.user, String(a.id), true));
});
test("approval rejection cancels the run and dispatches nothing", async () => {
  const f = setup();
  f.run(f.save());
  f.services.prepare = async () => ({ ...f.action, approval: true });
  await tick(f.store, f.services);
  f.store.decide(
    f.user,
    String(f.store.snapshot(f.user).approvals[0].id),
    false,
  );
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.snapshot(f.user).runs[0].status, "cancelled");
});
test("expired and modified approvals cannot execute", async () => {
  const f = setup();
  f.run(f.save());
  f.services.prepare = async () => ({ ...f.action, approval: true });
  await tick(f.store, f.services);
  const a = f.store.snapshot(f.user).approvals[0];
  const run = f.store.snapshot(f.user).runs[0];
  f.database
    .prepare("UPDATE wf_step_runs SET action=? WHERE run_id=?")
    .run(
      JSON.stringify({ ...f.action, args: { different: true } }),
      String(run.id),
    );
  assert.throws(() => f.store.decide(f.user, String(a.id), true), /changed/);
  f.advance(86400001);
  await tick(f.store, f.services);
  assert.equal(f.store.snapshot(f.user).approvals[0].status, "expired");
  assert.equal(f.calls.length, 0);
});
test("rate limits and Gemini quota unavailability back off durably", async () => {
  const f = setup();
  f.run(f.save());
  let attempts = 0;
  const prepare = f.services.prepare;
  f.services.prepare = async (...args) => {
    if (++attempts === 1)
      throw new WorkflowFault("Model quota temporarily unavailable", true);
    return prepare(...args);
  };
  await tick(f.store, f.services);
  assert.equal(f.store.snapshot(f.user).runs[0].status, "queued");
  assert.equal(await tick(f.store, f.services), false);
  f.advance(30001);
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 1);
  assert.match(
    String(f.store.snapshot(f.user).notifications[0].message),
    /quota/,
  );
});
test("duplicate event deliveries enqueue only one tenant-scoped run", () => {
  const f = setup();
  const w = f.store.save(f.user, { ...f.definition, trigger: "event" });
  f.database
    .prepare("INSERT INTO wf_triggers VALUES(?,?,?,?,?)")
    .run(w.id, "trigger", "account", "provider-user", "GITHUB_NEW_REPO");
  f.store.state(f.user, w.id, "active");
  assert.equal(
    f.store.event("delivery-1", "trigger", "account", "provider-user").queued,
    1,
  );
  assert.equal(
    f.store.event("delivery-1", "trigger", "account", "provider-user")
      .duplicate,
    true,
  );
  assert.equal(
    f.store.event("delivery-2", "trigger", "different-account", "provider-user")
      .queued,
    0,
  );
  assert.equal(f.store.snapshot(f.user).runs.length, 1);
});
test("failed reads retry with a finite budget; writes never replay on failure", async () => {
  const f = setup();
  f.run(f.save());
  f.services.execute = async () => {
    throw new WorkflowFault("429 provider rate limit", true);
  };
  for (let i = 0; i < 3; i++) {
    await tick(f.store, f.services);
    f.advance(400000);
  }
  assert.equal(f.store.snapshot(f.user).runs[0].status, "failed");
  const g = setup();
  g.run(g.save());
  g.services.prepare = async () => ({ ...g.action, write: true });
  let count = 0;
  g.services.execute = async () => {
    count++;
    throw new WorkflowFault("unknown", true);
  };
  await tick(g.store, g.services);
  const approval = g.store.snapshot(g.user).approvals[0];
  g.store.decide(g.user, String(approval.id), true);
  g.advance();
  await tick(g.store, g.services);
  assert.equal(count, 1);
  assert.equal(g.store.snapshot(g.user).runs[0].status, "failed");
});
test("worker restart recovers reads but marks interrupted dispatched writes uncertain", async () => {
  for (const write of [false, true]) {
    const f = setup();
    f.run(f.save());
    const claimed = f.store.claim()!;
    const a = { ...f.action, write };
    f.store.prepare(claimed, f.employee, a);
    f.store.dispatch(claimed, a);
    f.advance();
    const restarted = new WorkflowStore(f.database, f.store.now);
    await tick(restarted, f.services);
    if (write) {
      assert.equal(f.calls.length, 0);
      assert.equal(restarted.snapshot(f.user).runs[0].status, "failed");
      assert.match(String(restarted.snapshot(f.user).runs[0].error), /unknown/);
    } else assert.equal(f.calls.length, 1);
  }
});
test("leases exclude a second worker and cancelled queued work never executes", async () => {
  const f = setup();
  const r = f.run(f.save());
  assert.ok(f.store.claim());
  assert.equal(f.store.claim(), undefined);
  f.store.cancel(f.user, r.id);
  f.advance();
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.snapshot(f.user).runs[0].status, "cancelled");
});
test("workspace isolation includes edit, run, cancellation, history, and notification reads", () => {
  const f = setup();
  const id = f.save();
  const r = f.run(id);
  assert.throws(() => f.store.get(f.other, id), /not found/);
  assert.throws(() => f.store.save(f.other, f.definition, id));
  assert.throws(() => f.store.enqueue(f.other, id, "key"));
  assert.throws(() => f.store.cancel(f.other, r.id));
  const snap = f.store.snapshot(f.other);
  assert.deepEqual(snap.workflows, []);
  assert.deepEqual(snap.runs, []);
  assert.deepEqual(snap.steps, []);
  assert.deepEqual(snap.approvals, []);
  assert.deepEqual(snap.notifications, []);
});
test("immutable versions retain the definition of queued runs", () => {
  const f = setup();
  const id = f.save();
  const r = f.run(id);
  f.store.state(f.user, id, "paused");
  const saved = f.store.save(
    f.user,
    { ...f.definition, name: "Version two" },
    id,
  );
  assert.equal(saved.version, 2);
  assert.equal(f.store.definition(r).name, "Read business records");
  assert.throws(
    () =>
      f.database
        .prepare("UPDATE wf_versions SET definition=? WHERE workflow_id=?")
        .run("{}", id),
    /immutable/,
  );
});
test("conditions skip tools, pause suspends dispatch, and read-only tests refuse writes", async () => {
  const f = setup();
  const id = f.save({
    ...f.definition,
    steps: [
      ...f.definition.steps,
      {
        ...f.definition.steps[0],
        condition: { step: 0, path: "successful", equals: false },
      },
    ],
  });
  f.run(id);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.store.snapshot(f.user).steps.find((s) => s.position === 1)?.status,
    "skipped",
  );
  const g = setup();
  const w = g.save();
  g.run(w);
  g.store.state(g.user, w, "paused");
  assert.equal(await tick(g.store, g.services), false);
  const h = setup();
  h.run(h.save(), "test:read-only-key");
  h.services.prepare = async () => ({ ...h.action, write: true });
  await tick(h.store, h.services);
  assert.equal(h.calls.length, 0);
  assert.equal(h.store.snapshot(h.user).runs[0].status, "failed");
});
test("action hash canonicalizes nested parameter order", () => {
  const f = setup();
  assert.equal(
    hash({ ...f.action, args: { a: 1, b: { x: 2, y: 3 } } }),
    hash({ ...f.action, args: { b: { y: 3, x: 2 }, a: 1 } }),
  );
});

test("late provider receipt is retained after cancellation without reviving the run", async () => {
  const f = setup();
  const run = f.run(f.save());
  f.services.execute = async () => {
    f.store.cancel(f.user, run.id);
    return { successful: true, data: { receipt: "confirmed-late" } };
  };
  await tick(f.store, f.services);
  const snapshot = f.store.snapshot(f.user);
  assert.equal(snapshot.runs[0].status, "cancelled");
  assert.match(String(snapshot.steps[0].output), /confirmed-late/);
});
test("provider retry-after delays survive queue polling", async () => {
  const f = setup();
  f.run(f.save());
  f.services.prepare = async () => {
    throw new WorkflowFault("Provider rate limit", true, false, 180000);
  };
  await tick(f.store, f.services);
  f.advance(120000);
  assert.equal(await tick(f.store, f.services), false);
  f.advance(60001);
  assert.equal(await tick(f.store, f.services), true);
});

test("durable queue and prepared actions survive closing and reopening the SQLite file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentos-workflow-"));
  let reopened: DatabaseSync | undefined;
  try {
    const filename = path.join(dir, "queue.sqlite");
    const f = setup(filename);
    const r = f.run(f.save());
    const claimed = f.store.claim()!;
    f.store.prepare(claimed, f.employee, f.action);
    f.database.close();
    f.advance();
    reopened = new DatabaseSync(filename);
    reopened.exec("PRAGMA foreign_keys=ON");
    const restored = new WorkflowStore(reopened, f.store.now);
    await tick(restored, f.services);
    await tick(restored, f.services);
    assert.equal(restored.snapshot(f.user).runs[0].id, r.id);
    assert.equal(restored.snapshot(f.user).runs[0].status, "completed");
    assert.equal(f.calls.length, 1);
  } finally {
    reopened?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("truncated prior results cannot silently feed downstream actions", async () => {
  const f = setup();
  const id = f.save({
    ...f.definition,
    steps: [
      ...f.definition.steps,
      { ...f.definition.steps[0], name: "Next step" },
    ],
  });
  f.run(id);
  f.services.execute = async () => {
    f.calls.push({ action: f.action });
    return { successful: true, truncated: true, data: [] };
  };
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 1);
  assert.equal(f.store.snapshot(f.user).runs[0].status, "failed");
  assert.match(String(f.store.snapshot(f.user).runs[0].error), /truncated/);
});

test("event-source reservations are unique and cannot activate before provider registration", () => {
  const f = setup();
  const first = f.store.save(f.user, { ...f.definition, trigger: "event" });
  const second = f.store.save(f.user, {
    ...f.definition,
    name: "Second event workflow",
    trigger: "event",
  });
  f.database
    .prepare("INSERT INTO wf_triggers VALUES(?,?,?,?,?)")
    .run(
      first.id,
      "pending:123:workflow",
      "account",
      "provider-user",
      "GITHUB_NEW_REPO",
    );
  assert.throws(() => f.store.state(f.user, first.id, "active"), /Register/);
  assert.throws(
    () =>
      f.database
        .prepare("INSERT INTO wf_triggers VALUES(?,?,?,?,?)")
        .run(
          second.id,
          "other-instance",
          "account",
          "provider-user",
          "GITHUB_NEW_REPO",
        ),
    /UNIQUE/,
  );
});

test("worker health identifies an absent or stalled worker and recovers on heartbeat", () => {
  const f = setup();
  assert.equal(f.store.health().available, false);
  f.store.heartbeat();
  assert.equal(f.store.health().available, true);
  f.advance(300001);
  assert.equal(f.store.health().available, false);
  f.store.heartbeat();
  assert.equal(f.store.snapshot(f.user).worker.available, true);
});

test("agent observes actual results, persists its next action, and completes with a report", async () => {
  const f = setup();
  const definition = definitionSchema.parse({
    ...f.definition,
    execution: "agent",
  });
  const id = f.save(definition);
  f.run(id);
  f.services.decide = async (_u, _d, context, _signal, meter) => {
    meter();
    const previous = (context as { previousSteps: unknown[] }).previousSteps;
    return previous.length
      ? {
          kind: "complete",
          summary: "Retrieved repositories from GitHub; no changes requested.",
        }
      : {
          kind: "action",
          step: definition.steps[0],
          explanation: "Retrieve the requested repositories.",
        };
  };
  await tick(f.store, f.services);
  const restarted = new WorkflowStore(f.database, f.store.now);
  await tick(restarted, f.services);
  const snap = restarted.snapshot(f.user);
  assert.equal(snap.runs[0].status, "completed");
  assert.equal(snap.agentSteps.length, 1);
  assert.match(String(snap.summaries[0].summary), /GitHub/);
  assert.equal(f.calls.length, 1);
});

test("agent cannot finish without evidence or exceed its model budget", async () => {
  for (const early of [true, false]) {
    const f = setup();
    f.run(
      f.save(
        definitionSchema.parse({
          ...f.definition,
          execution: "agent",
          limits: { modelCalls: 1 },
        }),
      ),
    );
    f.services.decide = async (_u, _d, _c, _s, meter) => {
      meter();
      if (early) return { kind: "complete", summary: "Unsupported success" };
      meter();
      return {
        kind: "action",
        step: f.definition.steps[0],
        explanation: "Read",
      };
    };
    await tick(f.store, f.services);
    assert.equal(f.store.snapshot(f.user).runs[0].status, "failed");
    assert.equal(f.calls.length, 0);
  }
});

test("manual workflow overrides account-level automatic grants", async () => {
  const f = setup();
  f.services.prepare = async () => ({
    ...f.action,
    write: true,
    approval: false,
  });
  f.run(f.save());
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 0);
  assert.equal(f.store.snapshot(f.user).runs[0].status, "waiting_approval");
});

test("automatic execution binds employee account tool and destination; sensitive writes remain manual", async () => {
  for (const tool of ["GITHUB_CREATE_ISSUE", "GITHUB_DELETE_REPOSITORY"]) {
    const f = setup();
    const definition = definitionSchema.parse({
      ...f.definition,
      approvalMode: "automatic",
      authorization: {
        confirmed: true,
        scopes: [
          {
            employeeId: f.employee,
            toolkit: "github",
            accountId: "acct",
            tools: [tool],
            recipients: ["project"],
          },
        ],
      },
    });
    f.services.prepare = async () => ({
      ...f.action,
      tool,
      write: true,
      args: { repo: "project" },
    });
    f.run(f.save(definition));
    await tick(f.store, f.services);
    assert.equal(f.calls.length, tool === "GITHUB_CREATE_ISSUE" ? 1 : 0);
    const auth = f.database.prepare("SELECT * FROM wf_authorizations").get();
    assert.equal(auth?.actor_id, f.user.id);
  }
});

test("identical external actions cannot be dispatched again by recurring runs", async () => {
  const f = setup();
  const tool = "GITHUB_CREATE_ISSUE";
  f.services.prepare = async () => ({
    ...f.action,
    tool,
    write: true,
    args: { repo: "project", title: "Follow up message-1" },
  });
  const id = f.save(
    definitionSchema.parse({
      ...f.definition,
      approvalMode: "automatic",
      authorization: {
        confirmed: true,
        scopes: [
          {
            employeeId: f.employee,
            toolkit: "github",
            accountId: "acct",
            tools: [tool],
            recipients: ["project"],
          },
        ],
      },
    }),
  );
  f.run(id, "first");
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  f.run(id, "second");
  await tick(f.store, f.services);
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.store.snapshot(f.user).runs.find((r) => r.request_key === "second")
      ?.status,
    "failed",
  );
});

test("cancelled approvals never remain actionable", async () => {
  const f = setup();
  f.services.prepare = async () => ({ ...f.action, write: true });
  const r = f.run(f.save());
  await tick(f.store, f.services);
  f.store.cancel(f.user, r.id);
  const a = f.store.snapshot(f.user).approvals[0];
  assert.equal(a.status, "cancelled");
  assert.throws(() => f.store.decide(f.user, String(a.id), true));
});

test("recurring local schedules follow DST and avoid duplicate fall-back occurrences", () => {
  const s = scheduleSchema.parse({
    kind: "daily",
    timezone: "America/New_York",
    hour: 9,
  });
  assert.equal(
    nextSchedule(s, Date.UTC(2026, 2, 7, 15)),
    Date.UTC(2026, 2, 8, 13),
  );
  assert.equal(
    nextSchedule(s, Date.UTC(2026, 9, 31, 15)),
    Date.UTC(2026, 10, 1, 14),
  );
  const fold = scheduleSchema.parse({
    kind: "daily",
    timezone: "America/New_York",
    hour: 1,
    minute: 30,
  });
  assert.equal(
    nextSchedule(fold, Date.UTC(2026, 10, 1, 5, 45)),
    Date.UTC(2026, 10, 2, 6, 30),
  );
  const gap = scheduleSchema.parse({
    kind: "daily",
    timezone: "America/New_York",
    hour: 2,
    minute: 30,
  });
  assert.equal(
    nextSchedule(gap, Date.UTC(2026, 2, 8, 5)),
    Date.UTC(2026, 2, 9, 6, 30),
  );
});

test("processed Gmail source IDs prevent duplicate replies even when generated content changes", async () => {
  const f = setup();
  const recipient = "customer@example.test";
  const read = {
    ...f.definition.steps[0],
    toolkit: "gmail",
    tool: "GMAIL_FETCH_EMAILS",
    name: "Read inbox",
  };
  const reply = { ...read, tool: "GMAIL_SEND_EMAIL", name: "Reply" };
  const definition = definitionSchema.parse({
    ...f.definition,
    steps: [read, reply],
    approvalMode: "automatic",
    authorization: {
      confirmed: true,
      scopes: [
        {
          employeeId: f.employee,
          toolkit: "gmail",
          accountId: "acct",
          tools: [reply.tool],
          recipients: [recipient],
        },
      ],
    },
  });
  let revision = 0;
  f.services.prepare = async (_u, step) => ({
    ...f.action,
    toolkit: "gmail",
    tool: step.tool!,
    write: step.tool === reply.tool,
    args:
      step.tool === reply.tool
        ? {
            to: recipient,
            thread_id: "source-thread",
            body: `Reply revision ${++revision}`,
          }
        : { max_results: 5 },
  });
  f.services.execute = async (_u, action) => {
    f.calls.push({ action });
    return {
      successful: true,
      data: action.write
        ? { id: "sent-receipt" }
        : {
            messages: [
              {
                id: "source-message",
                threadId: "source-thread",
                labelIds: ["INBOX"],
                payload: {
                  headers: [
                    { name: "From", value: recipient },
                    { name: "To", value: "owner@example.test" },
                  ],
                },
              },
            ],
          },
    };
  };
  const id = f.save(definition);
  f.run(id, "morning-1");
  for (let i = 0; i < 3; i++) await tick(f.store, f.services);
  f.run(id, "morning-2");
  for (let i = 0; i < 2; i++) await tick(f.store, f.services);
  assert.equal(f.calls.filter((c) => c.action.write).length, 1);
  assert.equal(
    f.store.processed(f.store.snapshot(f.user).runs[0] as never).length,
    1,
  );
  assert.match(
    String(
      f.store.snapshot(f.user).runs.find((r) => r.request_key === "morning-2")
        ?.error,
    ),
    /already processed/,
  );
});

test("approval cancellation upgrade preserves approvals created by the prior schema", async () => {
  const f = setup();
  f.services.prepare = async () => ({ ...f.action, write: true });
  const r = f.run(f.save());
  await tick(f.store, f.services);
  const sql = String(
    f.database
      .prepare("SELECT sql FROM sqlite_master WHERE name='wf_approvals'")
      .get()?.sql,
  );
  f.database.exec(
    sql
      .replace("wf_approvals", "wf_approvals_previous")
      .replace(",'cancelled'", ""),
  );
  f.database.exec(
    "INSERT INTO wf_approvals_previous SELECT * FROM wf_approvals; DROP TABLE wf_approvals; ALTER TABLE wf_approvals_previous RENAME TO wf_approvals;",
  );
  const upgraded = new WorkflowStore(f.database, f.store.now);
  assert.equal(upgraded.snapshot(f.user).approvals[0].status, "pending");
  upgraded.cancel(f.user, r.id);
  assert.equal(upgraded.snapshot(f.user).approvals[0].status, "cancelled");
});

test("Gmail search → full content → proposed reply → approval → simulated send retains verified receipts", async () => {
  const f = setup();
  const definition = definitionSchema.parse({
    ...f.definition,
    execution: "agent",
    purpose: "Find exam grades and reply after approval",
    steps: [
      {
        ...f.definition.steps[0],
        toolkit: "gmail",
        tool: undefined,
        instruction:
          "Search matching messages, fetch full contents and reply after approval",
      },
    ],
  });
  const stages = [
    "GMAIL_LIST_MESSAGES",
    "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
    "GMAIL_REPLY_TO_THREAD",
  ];
  f.services.decide = async (_user, _definition, context) => {
    const previous = (context as { previousSteps: unknown[] }).previousSteps;
    return previous.length === 3
      ? { kind: "complete", summary: "Simulated send receipt verified." }
      : {
          kind: "action",
          explanation: "Next operation from observed results",
          step: { ...definition.steps[0], tool: stages[previous.length] },
        };
  };
  f.services.prepare = async (_user, step) => ({
    ...f.action,
    toolkit: "gmail",
    tool: step.tool!,
    write: step.tool === stages[2],
    args:
      step.tool === stages[2]
        ? {
            thread_id: "t1",
            recipient_email: "infusion201@gmail.com",
            message_body: "Thank you for the grade update.",
          }
        : {},
  });
  const sent: unknown[] = [];
  f.services.execute = async (_user, action) => {
    if (action.write) {
      sent.push(action.args);
      return {
        successful: true,
        data: { id: "fixture-sent" },
        simulated: true,
      };
    }
    return {
      successful: true,
      data:
        action.tool === stages[0]
          ? { messages: [{ id: "m1", threadId: "t1" }] }
          : {
              messageId: "m1",
              threadId: "t1",
              messageText: "Your exam grade is 80%.",
            },
    };
  };
  const run = f.run(f.save(definition));
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  assert.equal(sent.length, 0);
  let snapshot = f.store.snapshot(f.user);
  assert.equal(snapshot.runs[0].status, "waiting_approval");
  f.store.decide(f.user, String(snapshot.approvals[0].id), true);
  await tick(f.store, f.services);
  await tick(f.store, f.services);
  snapshot = f.store.snapshot(f.user);
  assert.equal(snapshot.runs[0].status, "completed");
  assert.equal(sent.length, 1);
  assert.equal(f.store.outputs(run).length, 3);
  assert.equal(f.store.outputs(run)[2].output.simulated, true);
});

test("processing outputs survive worker ticks and feed later integration arguments", async () => {
  const f = setup();
  const definition = definitionSchema.parse({
    ...f.definition,
    steps: [
      f.definition.steps[0],
      {
        ...f.definition.steps[0],
        name: "Select records",
        processing: { operation: "select", input: { $ref: "steps.0.data" } },
      },
      {
        ...f.definition.steps[0],
        name: "Consume records",
        arguments: { records: { $ref: "steps.1.data" } },
      },
    ],
  });
  const id = f.save(definition);
  const runId = f.run(id);
  let received: unknown;
  const services = {
    ...f.services,
    prepare: async (...args: Parameters<typeof f.services.prepare>) => {
      if (args[1].name === "Consume records")
        received = args[1].arguments.records;
      return f.services.prepare(...args);
    },
  };
  await tick(f.store, services);
  await tick(f.store, services);
  // Reconstructing the store simulates a worker restart over persistent state.
  const restarted = new WorkflowStore(f.database, () => f.store.now());
  await tick(restarted, services);
  await tick(restarted, services);
  assert.deepEqual(received, [{ name: "real provider fixture" }]);
  assert.equal(f.calls.length, 2);
  assert.ok(runId);
  f.database.close();
});

for (const scenario of [
  {
    app: "github",
    destination: "github",
    record: { id: "issue-1", title: "Crash" },
    output: { category: "bug" },
  },
  {
    app: "slack",
    destination: "slack",
    record: { id: "message-1", text: "Release ready" },
    output: { summary: "Release ready" },
  },
  {
    app: "googlecalendar",
    destination: "googlecalendar",
    record: { id: "event-1", duration: 90 },
    output: { followUp: true },
  },
  {
    app: "customcrm",
    destination: "slack",
    record: { id: "contact-1", name: "Customer" },
    output: { summary: "New customer" },
  },
]) {
  test(`${scenario.app} retrieval → structured processing → ${scenario.destination} approval and action`, async () => {
    const f = setup();
    const base = f.definition.steps[0];
    const definition = definitionSchema.parse({
      ...f.definition,
      steps: [
        { ...base, toolkit: scenario.app, tool: "FETCH_RECORDS" },
        {
          ...base,
          toolkit: scenario.app,
          name: "Process source",
          processing: {
            operation: "semantic",
            input: { $ref: "steps.0.data" },
            outputSchema: {
              type: "object",
              required: Object.keys(scenario.output),
              additionalProperties: false,
              properties: Object.fromEntries(
                Object.entries(scenario.output).map(([k, v]) => [
                  k,
                  { type: typeof v },
                ]),
              ),
            },
          },
        },
        {
          ...base,
          toolkit: scenario.destination,
          tool: "APPLY_RESULT",
          arguments: {
            source: { $ref: "steps.0.data.0.id" },
            result: { $ref: "steps.1.data" },
          },
        },
      ],
    });
    let actions = 0;
    let actualArgs: unknown;
    const services: WorkflowServices = {
      ...f.services,
      prepare: async (_user, step) => ({
        ...f.action,
        toolkit: step.toolkit,
        tool: step.tool!,
        args: step.arguments,
        write: step.tool === "APPLY_RESULT",
      }),
      process: async (_step, input) => {
        assert.deepEqual(input, [scenario.record]);
        return scenario.output;
      },
      execute: async (_user, action) => {
        if (action.write) {
          actions++;
          actualArgs = action.args;
          return { successful: true, data: { id: "outcome" } };
        }
        return { successful: true, data: [scenario.record] };
      },
    };
    f.run(f.save(definition));
    await tick(f.store, services);
    await tick(f.store, services);
    await tick(f.store, services);
    assert.equal(actions, 0);
    const approval = f.store.snapshot(f.user).approvals[0];
    f.store.decide(f.user, String(approval.id), true);
    await tick(f.store, services);
    await tick(f.store, services);
    assert.equal(actions, 1);
    assert.deepEqual(actualArgs, {
      source: scenario.record.id,
      result: scenario.output,
    });
    assert.equal(f.store.snapshot(f.user).runs[0].status, "completed");
    f.database.close();
  });
}

for (const grade of [65, 80]) {
  test(`grade ${grade}% with unread search hits reaches exact manual approval without dispatch`, async () => {
    const f = setup();
    const encouraging =
      "Don't get discouraged! Every exam is an opportunity to improve. Keep studying, stay positive, and believe in yourself. You've got this!";
    const congratulatory =
      "Great job! Congratulations on your exam result. Keep up the excellent work!";
    const expected = grade < 80 ? encouraging : congratulatory;
    const base = { ...f.definition.steps[0], toolkit: "gmail" };
    const definition = definitionSchema.parse({
      ...f.definition,
      purpose: "Retrieve exam grade and reply after approval",
      steps: [
        { ...base, tool: "GMAIL_LIST_MESSAGES" },
        {
          ...base,
          tool: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
          arguments: { message_id: { $ref: "steps.0.data.messages.0.id" } },
        },
        {
          ...base,
          tool: undefined,
          processing: {
            operation: "semantic",
            input: { $ref: "steps.1.data" },
            outputSchema: {
              type: "object",
              required: ["grade", "reply"],
              properties: {
                grade: { type: "number" },
                reply: { type: "string" },
              },
            },
          },
        },
        {
          ...base,
          tool: "GMAIL_REPLY_TO_THREAD",
          approval: true,
          arguments: {
            thread_id: { $ref: "steps.1.data.threadId" },
            recipient_email: "infusion201@gmail.com",
            message_body: { $ref: "steps.2.data.reply" },
          },
        },
      ],
    });
    let dispatches = 0;
    f.services.prepare = async (_user, step) => ({
      ...f.action,
      toolkit: "gmail",
      tool: step.tool!,
      args: step.arguments,
      write: step.tool === "GMAIL_REPLY_TO_THREAD",
    });
    f.services.process = async (_step, input) => {
      assert.equal(
        (input as { messageText: string }).messageText,
        `My exam grade is ${grade}%`,
      );
      return { grade, reply: expected };
    };
    f.services.execute = async (_user, action) => {
      if (action.write) {
        dispatches++;
        return { successful: true, data: { id: "simulated-reply" } };
      }
      if (action.tool === "GMAIL_LIST_MESSAGES")
        return {
          successful: true,
          data: {
            messages: [
              { id: "m1", threadId: "t1" },
              { id: "m2", threadId: "t2" },
              { id: "m3", threadId: "t3" },
              { id: "m4", threadId: "t4" },
            ],
          },
        };
      assert.equal(action.args.message_id, "m1");
      return {
        successful: true,
        data: {
          messageId: "m1",
          threadId: "t1",
          sender: "infusion201@gmail.com",
          subject: "Exam Grade",
          messageText: `My exam grade is ${grade}%`,
        },
      };
    };
    const run = f.run(f.save(definition));
    for (let i = 0; i < 4; i++) await tick(f.store, f.services);
    let snapshot = f.store.snapshot(f.user);
    assert.equal(snapshot.runs[0].status, "waiting_approval");
    assert.equal(dispatches, 0);
    const prepared = JSON.parse(String(snapshot.approvals[0].action));
    assert.equal(prepared.args.message_body, expected);
    assert.equal(prepared.args.recipient_email, "infusion201@gmail.com");
    assert.equal(prepared.sources[0].resourceId, "m1");
    assert.equal(
      prepared.sources[0].data.messageText,
      `My exam grade is ${grade}%`,
    );
    assert.equal(f.store.outputs(run)[2].output.data.grade, grade);
    await tick(f.store, f.services);
    assert.equal(dispatches, 0);
    f.store.decide(f.user, String(snapshot.approvals[0].id), true);
    await tick(f.store, f.services);
    await tick(f.store, f.services);
    assert.equal(dispatches, 1);
    snapshot = f.store.snapshot(f.user);
    assert.equal(snapshot.approvals[0].status, "consumed");
    f.database.close();
  });
}
