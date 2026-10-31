/** Recover one explicitly selected blocked run. Real reads only; never approves or sends. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { workerDatabase } from "../src/lib/workflows/services";
import { autonomousServices } from "../src/lib/jobs/services";
import { JobStore } from "../src/lib/jobs/store";
import { tickJob } from "../src/lib/jobs/engine";
import { gmailReplyEvidence } from "../src/lib/workflows/evidence";
import { gradeFrom, eventSource } from "../src/lib/jobs/gmail-source";
import type { Job } from "../src/lib/jobs/schema";
async function main() {
  const id = process.argv[2];
  assert.ok(
    id && process.argv.includes("--live-reads"),
    "Provide a job ID and --live-reads. Writes are prohibited.",
  );
  const db = workerDatabase();
  const original = await db.from("ai_jobs").select("*").eq("id", id).single();
  assert.ifError(original.error);
  const before = original.data as Job;
  assert.equal(before.status, "blocked");
  assert.equal(before.external_actions, 0);
  const runtime = autonomousServices(db);
  const execute = runtime.execute;
  runtime.execute = async (...args) => {
    assert.equal(
      args[1].write,
      false,
      "No outgoing actions may execute during verification.",
    );
    return execute(...args);
  };
  // Keep every old failure and receipt. Only this selected run is made review-only.
  const definition = {
    ...before.definition,
    approvalMode: "manual",
    limits: { ...before.definition.limits },
  };
  const changed = await db
    .from("ai_jobs")
    .update({ mode: "review", definition })
    .eq("id", id)
    .eq("status", "blocked");
  assert.ifError(changed.error);
  const store = new JobStore(db);
  const user = await runtime.identity({
    id,
    org_id: before.organization_id,
    user_id: before.user_id,
  } as Parameters<typeof runtime.identity>[0]);
  await store.mutate(await store.get(user, id), "retry", {
    actor: user.id,
    organization: user.orgId,
  });
  // Targeted compare-and-set claim prevents processing unrelated queued jobs.
  store.claim = async () => {
    const r = await db
      .from("ai_jobs")
      .update({
        status: "running",
        lease_token: randomUUID(),
        lease_until: new Date(Date.now() + 180000).toISOString(),
      })
      .eq("id", id)
      .eq("status", "queued")
      .select("*")
      .maybeSingle();
    assert.ifError(r.error);
    return r.data as Job | null;
  };
  for (let n = 0; n < 10; n++) {
    const current = await store.get(user, id);
    if (
      ["waiting_approval", "blocked", "completed", "uncertain"].includes(
        current.status,
      )
    )
      break;
    assert.ok(
      await tickJob(store, runtime),
      "Another worker claimed the selected job; inspect its status.",
    );
  }
  const saved = await store.get(user, id);
  const history = await store.history(saved);
  assert.equal(
    saved.status,
    "waiting_approval",
    saved.error || "Review checkpoint was not created.",
  );
  assert.equal(saved.external_actions, 0);
  const pending = saved.state.pending!;
  const source = gmailReplyEvidence(pending, history).source!;
  assert.ok(source);
  console.log(
    JSON.stringify(
      {
        jobId: id,
        status: saved.status,
        source: eventSource(saved),
        detectedGrade: gradeFrom(source.data),
        receipts: history
          .filter((s) => s.output?.successful)
          .map((s) => ({
            position: s.position,
            tool: s.action?.tool,
            logId: s.output?.logId,
            accountId: s.action?.accountId,
          })),
        pending,
        externalActions: saved.external_actions,
      },
      null,
      2,
    ),
  );
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : "Verification failed");
  process.exitCode = 1;
});
