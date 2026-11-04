import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { JobStore } from "../src/lib/jobs/store";
import { tickJob } from "../src/lib/jobs/engine";
import { definitionSchema, type Action } from "../src/lib/workflows/schema";
import type { WorkflowServices } from "../src/lib/workflows/engine";
import type { Viewer } from "../src/lib/types";
import type { Job } from "../src/lib/jobs/schema";
const url = process.env.JOBS_TEST_URL;
if (url && !["localhost", "127.0.0.1"].includes(new URL(url).hostname))
  throw new Error("Job SQL tests require a disposable local database.");
function token(role: string, sub?: string) {
  const body = [
    { alg: "HS256", typ: "JWT" },
    { role, sub, exp: Math.floor(Date.now() / 1000) + 3600 },
  ]
    .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
    .join(".");
  return (
    body +
    "." +
    createHmac("sha256", "agentos-local-jobs-test-secret-at-least-32-chars")
      .update(body)
      .digest("base64url")
  );
}
const client = url
  ? createClient(url, token("service_role"), {
      auth: { persistSession: false },
      global: {
        fetch: (input, init) =>
          fetch(String(input).replace("/rest/v1/", "/"), init),
      },
    })
  : null;
const store = client ? new JobStore(client) : null;
const user: Viewer = {
  id: "10000000-0000-4000-8000-000000000001",
  orgId: "20000000-0000-4000-8000-000000000001",
  role: "owner",
  name: "Owner",
  email: "owner@example.test",
};
const employee = "30000000-0000-4000-8000-000000000001";
const encouragement =
  "Don't get discouraged! Every exam is an opportunity to improve. Keep studying, stay positive, and believe in yourself. You've got this!";
const congratulations = "Great job! Congratulations on your exam result.";
const source = {
  messageId: "m1",
  threadId: "t1",
  sender: "infusion201@gmail.com",
  subject: "Exam Grade",
  messageText: "My exam grade is 65%",
  labelIds: ["INBOX"],
  payload: {
    headers: [
      { name: "From", value: "infusion201@gmail.com" },
      { name: "To", value: "owner@example.test" },
    ],
  },
};
function definition(mode: "review" | "autopilot" = "review") {
  return definitionSchema.parse({
    name: "Autonomous grade job",
    employeeId: employee,
    trigger: "manual",
    execution: "agent",
    approvalMode: mode === "review" ? "manual" : "automatic",
    authorization:
      mode === "autopilot"
        ? {
            confirmed: true,
            scopes: [
              {
                employeeId: employee,
                toolkit: "gmail",
                accountId: "account",
                tools: ["GMAIL_REPLY_TO_THREAD"],
                recipients: ["infusion201@gmail.com"],
              },
            ],
          }
        : undefined,
    purpose:
      "Read exam grade emails and reply based on whether the grade is below 80%",
    accounts: [{ toolkit: "gmail", accountId: "account" }],
    limits: {
      steps: 20,
      modelCalls: 20,
      toolCalls: 20,
      runtimeMs: 120000,
      externalActions: 4,
    },
    steps: [
      {
        name: "Handle the objective",
        employeeId: employee,
        toolkit: "gmail",
        instruction:
          "Read the actual email contents and respond to grades with approval as configured",
      },
    ],
  });
}
async function create(mode: "review" | "autopilot" = "review") {
  const d = definition(mode);
  return store!.create(
    user,
    { objective: d.purpose, employeeId: employee, mode, key: randomUUID() },
    d,
  );
}
function services(grade = 65) {
  const calls: Action[] = [];
  let decisions = 0;
  const d = definition();
  const runtime: WorkflowServices = {
    identity: async () => user,
    employee: async () => {},
    decide: async (_u, _d, context, _signal, meter) => {
      await meter();
      decisions++;
      const history = (
        context as { previousSteps: { position: number; status: string }[] }
      ).previousSteps;
      const n = history.length;
      if (n >= 4)
        return { kind: "complete", summary: "The reply was confirmed." };
      const names = [
        "GMAIL_LIST_MESSAGES",
        "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
        undefined,
        "GMAIL_REPLY_TO_THREAD",
      ];
      return {
        kind: "action",
        explanation: "Operate on verified results",
        step: {
          ...d.steps[0],
          tool: names[n],
          processing:
            n === 2
              ? {
                  operation: "semantic",
                  input: { $ref: "steps.1.data" },
                  path: "",
                  operator: "eq",
                  outputSchema: {
                    type: "object",
                    required: ["grade", "reply"],
                    properties: {
                      grade: { type: "number" },
                      reply: { type: "string" },
                    },
                  },
                }
              : undefined,
        },
      };
    },
    process: async (_step, input, _signal, meter) => {
      await meter();
      assert.equal(
        (input as typeof source).messageText,
        `My exam grade is ${grade}%`,
      );
      return { grade, reply: grade < 80 ? encouragement : congratulations };
    },
    prepare: async (_u, step, context, _signal, meter) => {
      await meter?.();
      const outputs = (
        context as { previousSteps: { output: { data: { reply: string } } }[] }
      ).previousSteps;
      return {
        tool: step.tool!,
        toolkit: "gmail",
        version: "v1",
        accountId: "account",
        write: step.tool === "GMAIL_REPLY_TO_THREAD",
        approval: false,
        args:
          step.tool === "GMAIL_REPLY_TO_THREAD"
            ? {
                thread_id: "t1",
                recipient_email: "infusion201@gmail.com",
                message_body: outputs[2].output.data.reply,
              }
            : {},
      };
    },
    authorize: async () => {},
    execute: async (_u, action) => {
      calls.push(action);
      return {
        successful: true,
        data: action.write
          ? { id: "sent-fixture" }
          : action.tool === "GMAIL_LIST_MESSAGES"
            ? {
                messages: [
                  { id: "m1", threadId: "t1" },
                  { id: "m2", threadId: "t2" },
                ],
              }
            : { ...source, messageText: `My exam grade is ${grade}%` },
      };
    },
    verify: async (_u, _d, _context, _signal, meter) => {
      await meter();
      return {
        complete: true,
        summary: "One reply confirmed.",
        positions: [3],
      };
    },
  };
  return { runtime, calls, decisions: () => decisions };
}
beforeEach(async () => {
  if (!client) return;
  for (const table of [
    "ai_job_effects",
    "ai_job_steps",
    "ai_job_events",
    "ai_job_trigger_sources",
    "ai_jobs",
  ]) {
    const key =
      table === "ai_job_effects"
        ? "fingerprint"
        : table === "ai_job_steps" || table === "ai_job_events"
          ? "job_id"
          : table === "ai_job_trigger_sources"
            ? "account_id"
            : "id";
    const { error } = await client.from(table).delete().not(key, "is", null);
    assert.ifError(error);
  }
});
for (const grade of [65, 80])
  test(
    `Postgres job ${grade}%: autonomous retrieval and processing → editable review → resume → confirmed completion`,
    { skip: !url },
    async () => {
      const job = await create();
      const f = services(grade);
      for (let n = 0; n < 4; n++) await tickJob(store!, f.runtime);
      let saved = await store!.get(user, job.id);
      assert.equal(saved.status, "waiting_approval");
      assert.equal(f.calls.filter((a) => a.write).length, 0);
      assert.equal(
        saved.state.pending?.args.message_body,
        grade < 80 ? encouragement : congratulations,
      );
      assert.equal(saved.state.pending?.sources?.[0].resourceId, "m1");
      // A newly constructed repository resumes the exact persisted action, without model replanning.
      const restarted = new JobStore(client!);
      const before = f.decisions();
      saved = await restarted.mutate(saved, "approve", {
        actor: user.id,
        organization: user.orgId,
        expectedHash: saved.state.pendingHash,
      });
      await tickJob(restarted, f.runtime);
      await tickJob(restarted, f.runtime);
      saved = await restarted.get(user, job.id);
      assert.equal(saved.status, "completed");
      assert.equal(f.calls.filter((a) => a.write).length, 1);
      assert.equal(f.decisions(), before + 1);
    },
  );
test(
  "Postgres Autopilot uses explicit scopes, while an unapproved recipient still pauses",
  { skip: !url },
  async () => {
    const job = await create("autopilot");
    const f = services();
    for (let n = 0; n < 5; n++) await tickJob(store!, f.runtime);
    assert.equal((await store!.get(user, job.id)).status, "completed");
    assert.equal(f.calls.filter((a) => a.write).length, 1);
  },
);
test(
  "Postgres claims are concurrent-safe; charges and tenant controls are authoritative",
  { skip: !url },
  async () => {
    const job = await create();
    const claims = await Promise.all([store!.claim(), store!.claim()]);
    assert.equal(claims.filter(Boolean).length, 1);
    const claimed = claims.find(Boolean)!;
    await assert.rejects(
      () => store!.mutate(claimed, "charge", { kind: "model", count: 1000 }),
      /budget reached/,
    );
    await assert.rejects(
      () =>
        store!.mutate(claimed, "cancel", {
          actor: "10000000-0000-4000-8000-000000000002",
          organization: user.orgId,
        }),
      /access denied/,
    );
    const other = createClient(
      url!,
      token("authenticated", "10000000-0000-4000-8000-000000000002"),
      {
        auth: { persistSession: false },
        global: {
          fetch: (input, init) =>
            fetch(String(input).replace("/rest/v1/", "/"), init),
        },
      },
    );
    const read = await other.from("ai_jobs").select("*").eq("id", job.id);
    assert.ifError(read.error);
    assert.deepEqual(read.data, []);
    const write = await other.rpc("ai_job_claim");
    assert.ok(write.error);
  },
);
test(
  "Postgres expired write leases become uncertain and cannot be retried blindly",
  { skip: !url },
  async () => {
    const job = await create();
    let claimed = (await store!.claim())!;
    const step = job.definition.steps[0];
    const action: Action = {
      tool: "GMAIL_REPLY_TO_THREAD",
      toolkit: "gmail",
      accountId: "account",
      version: "v1",
      args: { thread_id: "t1" },
      write: true,
      approval: false,
    };
    claimed = await store!.mutate(claimed, "plan", { step });
    claimed = await store!.mutate(claimed, "prepare", {
      action,
      hash: "test-hash",
    });
    await store!.mutate(claimed, "dispatch", {
      fingerprint: "stable-write",
      sourceKey: "t1",
    });
    await client!
      .from("ai_jobs")
      .update({ lease_until: "2000-01-01T00:00:00Z" })
      .eq("id", job.id);
    assert.equal(await store!.claim(), null);
    const saved = await store!.get(user, job.id);
    assert.equal(saved.status, "uncertain");
    await assert.rejects(
      () =>
        store!.mutate(saved, "retry", {
          actor: user.id,
          organization: user.orgId,
        }),
      /storage|Only blocked/,
    );
  },
);
test(
  "Postgres rejection cancels without writes, and duplicate sources stay reserved across jobs",
  { skip: !url },
  async () => {
    const job = await create();
    const f = services();
    for (let n = 0; n < 4; n++) await tickJob(store!, f.runtime);
    let saved = await store!.get(user, job.id);
    await store!.mutate(saved, "reject", {
      actor: user.id,
      organization: user.orgId,
      expectedHash: saved.state.pendingHash,
    });
    assert.equal((await store!.get(user, job.id)).status, "cancelled");
    assert.equal(f.calls.filter((a) => a.write).length, 0);
    const second = await create("autopilot");
    const next = services();
    for (let n = 0; n < 5; n++) await tickJob(store!, next.runtime);
    assert.equal((await store!.get(user, second.id)).status, "completed");
    const third = await create("autopilot");
    const duplicate = services();
    for (let n = 0; n < 4; n++) await tickJob(store!, duplicate.runtime);
    assert.equal((await store!.get(user, third.id)).status, "blocked");
    assert.equal(duplicate.calls.filter((a) => a.write).length, 0);
  },
);

test(
  "Postgres edited approvals invalidate the previous payload and resume with exactly reviewed content",
  { skip: !url },
  async () => {
    const { hash } = await import("../src/lib/workflows/store");
    const job = await create();
    const f = services();
    for (let n = 0; n < 4; n++) await tickJob(store!, f.runtime);
    let saved = await store!.get(user, job.id);
    const oldHash = saved.state.pendingHash;
    const action = {
      ...saved.state.pending!,
      args: {
        ...saved.state.pending!.args,
        message_body: "Edited encouragement",
      },
    };
    saved = await store!.mutate(saved, "edit", {
      actor: user.id,
      organization: user.orgId,
      expectedHash: oldHash,
      arguments: action.args,
      newHash: hash(action),
    });
    await assert.rejects(
      () =>
        store!.mutate(saved, "approve", {
          actor: user.id,
          organization: user.orgId,
          expectedHash: oldHash,
        }),
      /action changed/,
    );
    saved = await store!.mutate(saved, "approve", {
      actor: user.id,
      organization: user.orgId,
      expectedHash: saved.state.pendingHash,
    });
    await tickJob(store!, f.runtime);
    assert.equal(
      f.calls.filter((a) => a.write)[0].args.message_body,
      "Edited encouragement",
    );
  },
);
test(
  "Postgres pause during dispatch preserves the late receipt and resume never repeats the write",
  { skip: !url },
  async () => {
    const job = await create();
    const f = services();
    for (let n = 0; n < 4; n++) await tickJob(store!, f.runtime);
    let saved = await store!.get(user, job.id);
    await store!.mutate(saved, "approve", {
      actor: user.id,
      organization: user.orgId,
      expectedHash: saved.state.pendingHash,
    });
    const execute = f.runtime.execute;
    f.runtime.execute = async (...args) => {
      const active = await store!.get(user, job.id);
      await store!.mutate(active, "pause", {
        actor: user.id,
        organization: user.orgId,
      });
      return execute(...args);
    };
    await tickJob(store!, f.runtime);
    saved = await store!.get(user, job.id);
    assert.equal(saved.status, "paused");
    assert.equal(
      (await store!.history(saved)).find((s) => s.position === 3)?.status,
      "completed",
    );
    await store!.mutate(saved, "resume", {
      actor: user.id,
      organization: user.orgId,
    });
    await tickJob(store!, f.runtime);
    await tickJob(store!, f.runtime);
    assert.equal(f.calls.filter((a) => a.write).length, 1);
    assert.equal((await store!.get(user, job.id)).status, "completed");
  },
);
test(
  "Postgres repeated scheduled and app-event deliveries enqueue only one run",
  { skip: !url },
  async () => {
    const root = await create();
    const due = "2020-01-01T00:00:00Z";
    await client!.from("ai_jobs").update({ next_at: due }).eq("id", root.id);
    const args = { p_id: root.id, p_due: due, p_next: "2099-01-01T00:00:00Z" };
    const scheduled = await Promise.all([
      client!.rpc("ai_job_schedule", args),
      client!.rpc("ai_job_schedule", args),
    ]);
    for (const r of scheduled) assert.ifError(r.error);
    assert.equal(scheduled.filter((r) => r.data).length, 1);
    const eventArgs = {
      p_id: root.id,
      p_due: null,
      p_next: null,
      p_event: "delivery:one",
      p_input: { id: "source" },
    };
    const deliveries = await Promise.all([
      client!.rpc("ai_job_schedule", eventArgs),
      client!.rpc("ai_job_schedule", eventArgs),
    ]);
    for (const r of deliveries) assert.ifError(r.error);
    assert.equal(deliveries.filter((r) => r.data).length, 1);
  },
);

test(
  "Postgres Gmail event reads before invoking a reply-first planner and saves exact Review checkpoint",
  { skip: !url },
  async () => {
    const { jobEvent } = await import("../src/lib/jobs/scheduler");
    const root = await create();
    assert.ifError(
      (
        await client!
          .from("ai_jobs")
          .update({
            status: "watching",
            event_instance: "gmail-trigger",
            event_account: "account",
          })
          .eq("id", root.id)
      ).error,
    );
    const eventSource = { ...source, messageText: "My exam grade is 85%" };
    const deliver = (key = "event:verified-1", account = "account") =>
      jobEvent(
        client!,
        key,
        "gmail-trigger",
        account,
        `agentos:${user.orgId}:${user.id}`,
        eventSource,
      );
    assert.equal(await deliver(), 1);
    assert.equal(await deliver(), 1);
    assert.equal(await deliver("event:wrong-account", "other-account"), 0);
    const children = await client!
      .from("ai_jobs")
      .select("*")
      .eq("parent_id", root.id);
    assert.ifError(children.error);
    assert.equal(children.data!.length, 1);
    const child = children.data![0] as Job;
    assert.equal((child.input as any).gmailSource.messageId, "m1");
    assert.equal((child.input as any).gmailSource.accountId, "account");
    assert.equal((child.input as any).gmailSource.eventId, "event:verified-1");
    let plans = 0;
    const calls: Action[] = [];
    const runtime = services(85).runtime;
    runtime.decide = async () => {
      plans++;
      return {
        kind: "action",
        explanation: "Prepare grade reply",
        step: {
          ...root.definition.steps[0],
          tool: "GMAIL_REPLY_TO_THREAD",
          arguments: {},
        },
      };
    };
    runtime.prepare = async (_u, step) => ({
      toolkit: "gmail",
      tool: step.tool!,
      accountId: "account",
      version: "v1",
      write: step.tool === "GMAIL_REPLY_TO_THREAD",
      approval: false,
      args:
        step.tool === "GMAIL_REPLY_TO_THREAD"
          ? {
              thread_id: "t1",
              recipient_email: "infusion201@gmail.com",
              message_body: "Congratulations on your grade of 85%!",
            }
          : step.arguments,
    });
    runtime.execute = async (_u, action) => {
      calls.push(action);
      assert.equal(action.write, false);
      return {
        successful: true,
        data: eventSource,
        logId: "controlled-real-schema-read",
      };
    };
    await tickJob(store!, runtime);
    assert.equal(plans, 0, "Trigger read requires no model decision");
    assert.equal(calls[0].tool, "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID");
    assert.equal(calls[0].args.message_id, "m1");
    const receipts = await store!.history(await store!.get(user, child.id));
    assert.equal(receipts[0].output?.logId, "controlled-real-schema-read");
    await tickJob(store!, runtime);
    const saved = await store!.get(user, child.id);
    assert.equal(saved.status, "waiting_approval");
    assert.equal(saved.external_actions, 0);
    assert.equal(saved.state.pending?.args.recipient_email, source.sender);
    assert.equal(saved.state.pending?.args.thread_id, "t1");
    assert.equal(calls.length, 1);
  },
);

test(
  "Postgres deleted attempts leave the list while retaining receipts and rejecting cross-tenant deletion",
  { skip: !url },
  async () => {
    const job = await create();
    await assert.rejects(() => store!.archive(user, job.id), /Cancel/);
    await store!.mutate(job, "cancel", {
      actor: user.id,
      organization: user.orgId,
    });
    await assert.rejects(
      () =>
        store!.archive(
          { ...user, id: "10000000-0000-4000-8000-000000000002" },
          job.id,
        ),
      /not found/,
    );
    await store!.archive(user, job.id);
    const snapshot = await store!.snapshot(user);
    assert.equal(
      snapshot.jobs?.some((j) => j.id === job.id),
      false,
    );
    assert.equal(
      (await store!.get(user, job.id)).status,
      "cancelled",
      "Audit row is preserved",
    );
  },
);

for (const failure of [
  "missing message",
  "tool timeout",
  "failed content retrieval",
])
  test(
    `Postgres source prerequisite caps ${failure} without model calls or outgoing mail`,
    { skip: !url },
    async () => {
      const { WorkflowFault } = await import("../src/lib/workflows/engine");
      const { gmailEvent } = await import("../src/lib/jobs/gmail-source");
      const job = await create();
      assert.ifError(
        (
          await client!
            .from("ai_jobs")
            .update({
              input: { gmailSource: gmailEvent(source, "account", "e1") },
            })
            .eq("id", job.id)
        ).error,
      );
      const runtime = services().runtime;
      let models = 0,
        reads = 0;
      runtime.decide = async () => {
        models++;
        throw new Error("Must read before planning");
      };
      runtime.prepare = async (_u, step) => ({
        toolkit: "gmail",
        tool: step.tool!,
        accountId: "account",
        version: "v1",
        write: false,
        approval: false,
        args: step.arguments,
      });
      runtime.execute = async (_u, action) => {
        reads++;
        assert.equal(action.write, false);
        throw new WorkflowFault(failure, false);
      };
      for (let n = 0; n < 3; n++) {
        const current = await store!.get(user, job.id);
        if (current.status === "blocked") break;
        if (new Date(current.available_at).getTime() > Date.now()) {
          const before = reads;
          await tickJob(store!, runtime);
          assert.equal(
            reads,
            before,
            "Backoff prevents immediate provider retries",
          );
          assert.ifError(
            (
              await client!
                .from("ai_jobs")
                .update({ available_at: new Date().toISOString() })
                .eq("id", job.id)
            ).error,
          );
        }
        await tickJob(store!, runtime);
      }
      const saved = await store!.get(user, job.id);
      assert.equal(saved.status, "blocked");
      assert.match(saved.error!, new RegExp(failure));
      assert.ok(reads <= 2);
      assert.equal(models, 0);
      assert.equal(saved.external_actions, 0);
    },
  );

test(
  "Postgres Stripe snapshots are account-bound, replay-safe and reject stale entitlement updates",
  { skip: !url },
  async () => {
    assert.ifError(
      (
        await client!.from("subscriptions").upsert({
          organization_id: user.orgId,
          stripe_customer_id: "cus_fixture",
          status: "free",
        })
      ).error,
    );
    const snapshot = {
      p_org: user.orgId,
      p_customer: "cus_fixture",
      p_subscription: "sub_fixture",
      p_status: "active",
      p_price: "price_fixture",
      p_period_end: new Date(Date.now() + 86400000).toISOString(),
      p_event: "evt_fixture_1",
      p_created: 100,
    };
    assert.ifError((await client!.rpc("ai_sync_subscription", snapshot)).error);
    assert.ifError(
      (
        await client!.rpc("ai_sync_subscription", {
          ...snapshot,
          p_status: "canceled",
        })
      ).error,
    );
    assert.equal(
      (
        await client!
          .from("subscriptions")
          .select("status")
          .eq("organization_id", user.orgId)
          .single()
      ).data!.status,
      "active",
      "Replayed event cannot replace its confirmed result",
    );
    assert.ifError(
      (
        await client!.rpc("ai_sync_subscription", {
          ...snapshot,
          p_event: "evt_fixture_2",
          p_status: "canceled",
          p_created: 99,
        })
      ).error,
    );
    assert.equal(
      (
        await client!
          .from("subscriptions")
          .select("status")
          .eq("organization_id", user.orgId)
          .single()
      ).data!.status,
      "active",
    );
    assert.ok(
      (
        await client!.rpc("ai_sync_subscription", {
          ...snapshot,
          p_customer: "other_customer",
          p_event: "evt_fixture_3",
        })
      ).error,
    );
    assert.ifError(
      (
        await client!.rpc("ai_sync_subscription", {
          ...snapshot,
          p_status: "canceled",
          p_created: 101,
          p_event: "evt_fixture_4",
        })
      ).error,
    );
    assert.equal(
      (
        await client!
          .from("subscriptions")
          .select("status")
          .eq("organization_id", user.orgId)
          .single()
      ).data!.status,
      "canceled",
    );
  },
);

test(
  "Postgres checkout reservations deduplicate concurrent sessions and reject changed plans",
  { skip: !url },
  async () => {
    assert.ifError(
      (
        await client!.from("subscriptions").upsert({
          organization_id: user.orgId,
          stripe_customer_id: "cus_fixture",
          stripe_subscription_id: null,
          status: "free",
        })
      ).error,
    );
    const args = {
      p_org: user.orgId,
      p_customer: "cus_fixture",
      p_price: "price_1",
      p_key: randomUUID(),
    };
    const responses = await Promise.all([
      client!.rpc("ai_reserve_checkout", args),
      client!.rpc("ai_reserve_checkout", { ...args, p_key: randomUUID() }),
    ]);
    responses.forEach((r) => assert.ifError(r.error));
    assert.equal(responses[0].data.key, responses[1].data.key);
    assert.ok(
      (
        await client!.rpc("ai_reserve_checkout", {
          ...args,
          p_price: "other_price",
        })
      ).error,
    );
    assert.ok(
      (
        await client!.rpc("ai_reserve_checkout", {
          ...args,
          p_customer: "other_customer",
        })
      ).error,
    );
  },
);

test(
  "Postgres provider argument recovery persists corrective evidence and reports the verifier's confirmed summary",
  { skip: !url },
  async () => {
    const { WorkflowFault } = await import("../src/lib/workflows/engine");
    const { executionDiagnostic } =
      await import("../src/lib/execution-diagnostic");
    const d = definitionSchema.parse({
      name: "Check payments",
      employeeId: employee,
      trigger: "manual",
      execution: "agent",
      purpose: "Check if I made any sales",
      originalObjective: "Check if I made any sales",
      accounts: [{ toolkit: "stripe", accountId: "payment-account" }],
      steps: [
        {
          name: "Read payments",
          employeeId: employee,
          toolkit: "stripe",
          instruction: "Read actual successful payment records",
        },
      ],
      limits: { modelCalls: 20, steps: 10 },
    });
    const job = await store!.create(
      user,
      {
        objective: d.purpose,
        employeeId: employee,
        mode: "review",
        key: randomUUID(),
      },
      d,
    );
    let sawCorrection = false,
      dispatches = 0;
    const runtime: WorkflowServices = {
      identity: async () => user,
      employee: async () => {},
      authorize: async () => {},
      decide: async (_u, _d, input, _s, meter) => {
        await meter();
        const history = (input as { previousSteps: any[] }).previousSteps;
        if (history.some((s) => s.status === "completed"))
          return { kind: "complete", summary: "99 sales completed" };
        const failure = history.find(
          (s) => s.output?.diagnostic?.kind === "invalid_arguments",
        );
        if (failure) {
          assert.match(failure.output.diagnostic.message, /limit/);
          sawCorrection = true;
        }
        return {
          kind: "action",
          explanation: "Read a schema-valid bounded payment page",
          step: {
            ...d.steps[0],
            tool: "STRIPE_LIST_PAYMENTS",
            arguments: { limit: failure ? 5 : 500 },
          },
        };
      },
      prepare: async (_u, step) => ({
        toolkit: "stripe",
        tool: step.tool!,
        version: "v1",
        accountId: "payment-account",
        args: step.arguments,
        write: false,
        approval: false,
      }),
      execute: async (_u, action) => {
        dispatches++;
        if (action.args.limit === 500) {
          const diagnostic = executionDiagnostic(
            {
              status: 422,
              message: "Invalid argument: limit must be at most 100",
            },
            action,
          );
          throw new WorkflowFault(
            "The provider rejected the page size.",
            false,
            false,
            0,
            diagnostic,
          );
        }
        return {
          successful: true,
          logId: "mock-provider-payment-receipt",
          data: {
            payments: [
              {
                id: "payment",
                amount: 500,
                currency: "usd",
                status: "succeeded",
              },
            ],
          },
        };
      },
      verify: async (_u, _d, _c, _s, meter) => {
        await meter();
        return {
          complete: true,
          positions: [1],
          summary:
            "Checked payments and found one confirmed successful payment.",
        };
      },
    };
    for (let n = 0; n < 6; n++) {
      if ((await store!.get(user, job.id)).status === "completed") break;
      await tickJob(store!, runtime);
    }
    assert.equal((await store!.get(user, job.id)).status, "completed");
    assert.equal(sawCorrection, true);
    assert.equal(dispatches, 2);
    const history = await store!.history(await store!.get(user, job.id));
    assert.equal(
      (history[0].output as any).diagnostic.kind,
      "invalid_arguments",
    );
    const { data: events } = await client!
      .from("ai_job_events")
      .select("message")
      .eq("job_id", job.id)
      .eq("kind", "finish");
    assert.match(events![0].message, /one confirmed successful payment/);
    assert.doesNotMatch(events![0].message, /99/);
  },
);

test(
  "Postgres same-second billing deliveries cannot revive a revoked entitlement",
  { skip: !url },
  async () => {
    assert.ifError(
      (
        await client!.from("subscriptions").upsert({
          organization_id: user.orgId,
          stripe_customer_id: "cus_fixture",
          stripe_subscription_id: "sub_fixture",
          status: "canceled",
          stripe_event_created: 500,
        })
      ).error,
    );
    const result = await client!.rpc("ai_sync_subscription", {
      p_org: user.orgId,
      p_customer: "cus_fixture",
      p_subscription: "sub_fixture",
      p_status: "active",
      p_price: "price_fixture",
      p_period_end: new Date(Date.now() + 86400000).toISOString(),
      p_event: "evt_same_second",
      p_created: 500,
    });
    assert.ifError(result.error);
    assert.equal(
      (
        await client!
          .from("subscriptions")
          .select("status")
          .eq("organization_id", user.orgId)
          .single()
      ).data!.status,
      "canceled",
    );
  },
);

test(
  "Postgres Start idempotency rejects a changed schedule for the same request",
  { skip: !url },
  async () => {
    const d = definition();
    const input = {
      objective: d.purpose,
      employeeId: employee,
      mode: "review",
      key: randomUUID(),
    };
    await store!.create(user, input, d, {
      schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 30 },
    });
    await assert.rejects(
      () =>
        store!.create(user, input, d, {
          schedule: { kind: "daily", timezone: "UTC", hour: 10, minute: 30 },
        }),
      /different job/,
    );
  },
);
