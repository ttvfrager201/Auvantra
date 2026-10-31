/** Opt-in real Gemini/Composio reads. Cloud mode polls the production worker. Never approves or sends. */
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { autonomousServices } from "../src/lib/jobs/services";
import { JobStore } from "../src/lib/jobs/store";
import { jobInput } from "../src/lib/jobs/schema";
import { jobDefinition } from "../src/lib/jobs/definition";
import { tickJob } from "../src/lib/jobs/engine";
import { jobConnections } from "../src/lib/jobs/connections";
import { workerDatabase, workflowStore } from "../src/lib/workflows/services";
import type { Run } from "../src/lib/workflows/store";
async function main() {
  assert.ok(
    process.argv.includes("--live-reads"),
    "Pass --live-reads to authorize real Gmail reads. External writes are always disabled.",
  );
  const cloud = process.argv.includes("--cloud-state");
  const old = workflowStore()
    .database.prepare(
      "SELECT * FROM wf_runs WHERE workflow_id=? ORDER BY created_at DESC LIMIT 1",
    )
    .get(
      process.env.WORKFLOW_TEST_WORKFLOW_ID ||
        "57cd4bca-7fe4-40a8-8c43-48a32d94e86e",
    ) as Run | undefined;
  assert.ok(old, "Select an existing authorized Gmail workflow.");
  const services = autonomousServices(workerDatabase());
  const user = await services.identity(old);
  for (const id of [user.id, user.orgId, old.employee_id]) z.uuid().parse(id);
  let client: SupabaseClient;
  if (cloud) client = workerDatabase();
  else {
    const url = process.env.JOBS_TEST_URL || "http://127.0.0.1:55440";
    assert.ok(
      ["localhost", "127.0.0.1"].includes(new URL(url).hostname),
      "Local verification requires a disposable database.",
    );
    const container =
      process.env.JOBS_TEST_DB_CONTAINER || "agentos-jobs-test-db";
    assert.match(container, /^agentos-[a-z0-9-]*test[a-z0-9-]*$/);
    execFileSync(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-U",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
      ],
      {
        input: `insert into auth.users(id) values('${user.id}') on conflict do nothing;insert into public.organizations(id,name,owner_id) values('${user.orgId}','Live read verification','${user.id}') on conflict do nothing;insert into public.organization_members values('${user.orgId}','${user.id}','owner') on conflict do nothing;insert into public.agents(id,organization_id,name,template,instructions,tool_limit) values('${old.employee_id}','${user.orgId}','Alex','Supervisor','Live read verification only',10) on conflict do nothing;`,
        stdio: ["pipe", "ignore", "pipe"],
      },
    );
    const payload = [
      { alg: "HS256", typ: "JWT" },
      { role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 },
    ]
      .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
      .join(".");
    const jwt =
      payload +
      "." +
      createHmac("sha256", "agentos-local-jobs-test-secret-at-least-32-chars")
        .update(payload)
        .digest("base64url");
    client = createClient(url, jwt, {
      auth: { persistSession: false },
      global: {
        fetch: (input, init) =>
          fetch(String(input).replace("/rest/v1/", "/"), init),
      },
    });
  }
  const store = new JobStore(client);
  const accounts = (await jobConnections(user, old.employee_id)).filter(
    (a) => a.toolkit === "gmail" && a.mode !== "block",
  );
  assert.equal(accounts.length, 1);
  const input = jobInput.parse({
    objective:
      "Check emails from infusion201@gmail.com, identify grades, and reply differently depending on whether the grade is above or below 80%. Give an encouraging note for a grade below 80% and congratulations for 80% or higher." +
      (process.argv.includes("--exam-grade")
        ? ' For this verification, only process emails whose subject is exactly "Exam Grade".'
        : ""),
    employeeId: old.employee_id,
    mode: "review",
    key: randomUUID(),
    limits: {
      steps: 16,
      modelCalls: 60,
      toolCalls: 12,
      runtimeMs: 600000,
      externalActions: 0,
    },
  });
  const job = await store.create(user, input, jobDefinition(input, accounts));
  const execute = services.execute;
  services.execute = async (...args) => {
    assert.equal(
      args[1].write,
      false,
      "The verification runner prohibits all external writes.",
    );
    return execute(...args);
  };
  for (let i = 0; i < (cloud ? 180 : 40); i++) {
    const current = await store.get(user, job.id);
    if (
      [
        "waiting_approval",
        "blocked",
        "completed",
        "uncertain",
        "cancelled",
      ].includes(current.status)
    )
      break;
    if (cloud) await delay(2000);
    else if (!(await tickJob(store, services))) await delay(1000);
  }
  const saved = await store.get(user, job.id);
  assert.equal(
    saved.status,
    "waiting_approval",
    saved.error ||
      "The employee did not reach approval within the verification budget.",
  );
  assert.equal(saved.external_actions, 0);
  const receipts = (await store.history(saved)).filter(
    (s) => s.action && s.output?.successful === true,
  );
  assert.ok(receipts.length > 0);
  console.log(
    JSON.stringify(
      {
        jobId: job.id,
        state: saved.status,
        storage: cloud
          ? "connected Supabase project"
          : "disposable local PostgreSQL/PostgREST",
        realReadReceipts: receipts.map((s) => ({
          position: s.position,
          tool: s.action?.tool,
          logId: s.output?.logId,
        })),
        modelCalls: saved.model_calls,
        externalDispatches: saved.external_actions,
        proposedAction: saved.state.pending,
      },
      null,
      2,
    ),
  );
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Verification failed");
  process.exitCode = 1;
});
