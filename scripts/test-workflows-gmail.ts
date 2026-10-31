/** Real Gmail reads only. Uses an isolated durable queue and the production adapter/engine. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { getComposio, composioUserId } from "../src/lib/composio";
import {
  workerDatabase,
  workflowServices,
} from "../src/lib/workflows/services";
import { WorkflowStore } from "../src/lib/workflows/store";
import { definitionSchema } from "../src/lib/workflows/schema";
import { tick } from "../src/lib/workflows/engine";
import { gmailContentEvidence } from "../src/lib/workflows/evidence";
import type { Viewer } from "../src/lib/types";

async function main() {
  const prepareReply = process.argv.includes("--prepare-reply");
  const database = workerDatabase();
  const owners = await database
    .from("organization_members")
    .select("organization_id,user_id")
    .eq("role", "owner");
  assert.ifError(owners.error);
  const candidates: { user: Viewer; accountId: string }[] = [];
  for (const owner of owners.data || []) {
    if (
      process.env.WORKFLOW_TEST_USER_ID &&
      owner.user_id !== process.env.WORKFLOW_TEST_USER_ID
    )
      continue;
    const user: Viewer = {
      id: owner.user_id,
      orgId: owner.organization_id,
      role: "owner",
      name: "Workflow verification",
      email: "",
    };
    const accounts = await getComposio().connectedAccounts.list({
      userIds: [composioUserId(user)],
      toolkitSlugs: ["gmail"],
      statuses: ["ACTIVE"],
      accountType: "PRIVATE",
      limit: 100,
    });
    const active = accounts.items.filter(
      (a) => !a.isDisabled && a.toolkit.slug === "gmail",
    );
    if (active.length === 1 && !accounts.nextCursor)
      candidates.push({ user, accountId: active[0].id });
  }
  assert.equal(
    candidates.length,
    1,
    "Select one verified Gmail owner using WORKFLOW_TEST_USER_ID when multiple owners have Gmail.",
  );
  const { user, accountId } = candidates[0];
  const employees = await database
    .from("agents")
    .select("id,tool_limit")
    .eq("organization_id", user.orgId)
    .eq("status", "active")
    .is("deleted_at", null)
    .gte("tool_limit", 4)
    .limit(1);
  assert.ifError(employees.error);
  assert.ok(
    employees.data?.[0],
    "An active employee with at least four tool calls is required.",
  );
  const employeeId = employees.data[0].id;
  const directory = path.resolve(process.env.AGENTOS_DATA_DIR || ".data");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(
    directory,
    `gmail-verification-${randomUUID()}.sqlite`,
  );
  const connection = new DatabaseSync(filename);
  // Queue foreign keys refer only to these verified identities. Never consume the app's queue.
  connection.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE organizations(id TEXT PRIMARY KEY);",
  );
  connection.prepare("INSERT INTO users VALUES(?)").run(user.id);
  connection.prepare("INSERT INTO organizations VALUES(?)").run(user.orgId);
  const store = new WorkflowStore(connection);
  const objective =
    "Find up to 3 emails from infusion201@gmail.com about exam grades. Search with from:infusion201@gmail.com (exam OR grade OR grades). Retrieve actual full message contents for every returned message ID before analysis. Identify any explicit grade percentage and compare to 80% (above, below, equal); report ambiguous or missing grades honestly. If there are no matching messages, report no matches. " +
    (prepareReply
      ? "Prepare an appropriate reply to the actual sender based on whether the grade is above, below, or equal to 80%. If there is no unambiguous grade, report the ambiguity without preparing a reply. Ask for approval before sending. Do not claim completion until a reply is actually sent; preparing the send action will request approval."
      : "Read only: never create a draft, send, reply, or modify Gmail. Report the result from verified data.");
  const definition = definitionSchema.parse({
    name: "Gmail grade read-only verification",
    employeeId,
    trigger: "manual",
    execution: "agent",
    approvalMode: "manual",
    purpose: objective,
    originalObjective: objective,
    accounts: [{ toolkit: "gmail", accountId }],
    retries: 0,
    steps: [
      {
        name: "Read and analyze matching grade emails",
        employeeId,
        toolkit: "gmail",
        instruction: objective,
      },
    ],
  });
  const workflow = store.save(user, definition);
  store.state(user, workflow.id, "active");
  const run = store.enqueue(
    user,
    workflow.id,
    `${prepareReply ? "preview" : "test"}:${randomUUID()}`,
  );
  const services = workflowServices(database);
  const execute = services.execute;
  services.execute = async (viewer, action, signal) => {
    assert.equal(
      action.write,
      false,
      "Verification must never dispatch an outgoing action.",
    );
    return execute(viewer, action, signal);
  };
  try {
    for (let count = 0; count < 25; count++) {
      await tick(store, services);
      const current = connection
        .prepare("SELECT status,error FROM wf_runs WHERE id=?")
        .get(run.id)!;
      console.info(JSON.stringify({ tick: count + 1, status: current.status }));
      if (prepareReply && current.status === "waiting_approval") {
        const evidence = gmailContentEvidence(store.outputs(run));
        assert.equal(evidence.missing.length, 0);
        assert.ok(evidence.retrieved.length > 0);
        const pending = connection
          .prepare(
            "SELECT action FROM wf_step_runs WHERE run_id=? AND status='prepared'",
          )
          .get(run.id);
        assert.ok(pending);
        const action = JSON.parse(String(pending.action));
        assert.equal(action.write, true);
        assert.equal(action.approval, true);
        console.info(
          JSON.stringify({
            result: "PASS: proposed reply awaiting approval; nothing sent",
            verifiedReadReceipts: store.outputs(run).length,
            retrievedMessages: evidence.retrieved.length,
            evidenceFile: filename,
            runId: run.id,
          }),
        );
        return;
      }
      if (current.status === "completed") {
        const evidence = gmailContentEvidence(store.outputs(run));
        assert.equal(evidence.missing.length, 0);
        assert.ok(
          store
            .outputs(run)
            .every((o) => o.output.successful === true && !o.action.write),
        );
        console.info(
          JSON.stringify({
            result: "PASS",
            verifiedReceipts: store.outputs(run).length,
            discoveredMessages: evidence.discovered.length,
            retrievedMessages: evidence.retrieved.length,
            evidenceFile: filename,
            runId: run.id,
          }),
        );
        return;
      }
      if (
        ["failed", "cancelled", "waiting_approval", "paused"].includes(
          String(current.status),
        )
      )
        throw new Error(
          `Verification stopped: ${current.status}. ${current.error || "Inspect persisted diagnostics."}`,
        );
    }
    throw new Error("Verification exceeded its tick budget.");
  } finally {
    store.state(user, workflow.id, "paused");
    connection.close();
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Gmail verification failed.",
  );
  process.exitCode = 1;
});
