/** Apply the complete migration chain and exercise batch controls in disposable local PostgreSQL. */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import {
  scopeFixture,
  scopeOrg,
  scopeUser,
} from "../tests/support/job-scope-fixture";
import { hash, dispatchHash } from "../src/lib/workflows/store";
import type { Action } from "../src/lib/workflows/schema";
const name = `agentos-native-batch-${process.pid}`;
const docker = (args: string[], input?: string) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
const sql = (input: string) =>
  docker(
    [
      "exec",
      "-i",
      name,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-Atq",
    ],
    input,
  ).trim();
const literal = (value: unknown) =>
  "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";
let negativeCases = 0;
function denied(statement: string, pattern: RegExp) {
  try {
    sql(statement);
  } catch (error) {
    assert.match(
      String((error as { stderr?: string }).stderr || error),
      pattern,
    );
    negativeCases++;
    return;
  }
  throw new Error("An unauthorized operation unexpectedly succeeded");
}
function seed(count = 2) {
  const f = scopeFixture(),
    id = f.job.id;
  const action: Action = {
    ...f.action,
    toolkit: "project",
    tool: "PROJECT_BATCH_CREATE_TASKS",
    accountId: "test-account",
    args: {
      project_id: `p-${id}`,
      records: Array.from({ length: count }, (_, i) => ({
        name: `Record${i + 1}`,
        email: `person${i + 1}@example.test`,
      })),
    },
    batch: {
      jobId: id,
      jobVersion: 1,
      itemCount: count,
      contract: {
        strategy: "NATIVE_BATCH",
        itemsField: "records",
        maxItems: 25,
        fingerprint: "test-schema-fingerprint",
        resultsPath: ["results"],
        indexField: "index",
        idField: "id",
        statusField: "success",
        statusType: "boolean",
      },
    },
  };
  const state = {
    pending: action,
    pendingHash: hash(action),
    approvalExpires: new Date(Date.now() + 3600000).toISOString(),
  };
  sql(
    `insert into ai_jobs(id,organization_id,user_id,employee_id,objective,mode,status,definition,state,request_key) values('${id}','${scopeOrg}','${scopeUser}','${f.job.employee_id}','Create project task records','review','waiting_approval',${literal({ ...f.job.definition, accounts: [{ toolkit: "project", accountId: "test-account" }] })},${literal(state)},'${randomUUID()}');insert into ai_job_steps(job_id,position,organization_id,user_id,status,action)values('${id}',0,'${scopeOrg}','${scopeUser}','prepared',${literal(action)});`,
  );
  return { id, action, state };
}
function approve(
  f: ReturnType<typeof seed>,
  expectedHash = f.state.pendingHash,
) {
  sql(
    `select ai_job_mutate('${f.id}',null,'approve',${literal({ actor: scopeUser, organization: scopeOrg, expectedHash })});`,
  );
  return JSON.parse(sql("select ai_job_claim();"));
}
function dispatch(id: string, token: string, action: Action) {
  return `select ai_job_mutate('${id}','${token}','dispatch',${literal({ fingerprint: dispatchHash(action) })});`;
}
function cancel(id: string) {
  sql(
    `select ai_job_mutate('${id}',null,'cancel',${literal({ actor: scopeUser, organization: scopeOrg })});`,
  );
}
async function main() {
  try {
    docker([
      "run",
      "-d",
      "--name",
      name,
      "-e",
      "POSTGRES_PASSWORD=local-only",
      "postgres:17-alpine",
    ]);
    for (let i = 0; i < 40; i++) {
      try {
        docker([
          "exec",
          name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ]);
        break;
      } catch {
        if (i === 39) throw new Error("PostgreSQL startup failed");
        await delay(300);
      }
    }
    sql(readFileSync("tests/support/jobs-bootstrap.sql", "utf8"));
    const migrations = readdirSync("supabase/migrations")
      .filter((file) => file.endsWith(".sql"))
      .sort();
    for (const file of migrations)
      sql(readFileSync(`supabase/migrations/${file}`, "utf8"));
    sql(readFileSync("tests/support/jobs-fixtures.sql", "utf8"));
    assert.equal(
      sql(
        "select has_function_privilege('anon','public.ai_job_mutate(uuid,uuid,text,jsonb)','execute');",
      ),
      "f",
    );
    assert.equal(
      sql(
        "select has_function_privilege('service_role','public.ai_job_mutate_before_batch(uuid,uuid,text,jsonb)','execute');",
      ),
      "f",
    );
    assert.equal(
      sql(
        "select relrowsecurity from pg_class where oid='public.ai_job_batch_items'::regclass;",
      ),
      "t",
    );
    const f = seed();
    const job = approve(f);
    sql(dispatch(f.id, job.lease_token, f.action));
    assert.equal(
      sql(`select external_actions from ai_jobs where id='${f.id}';`),
      "2",
    );
    assert.equal(
      sql(`select count(*) from ai_job_batch_items where job_id='${f.id}';`),
      "2",
    );
    denied(dispatch(f.id, job.lease_token, f.action), /already dispatched/);
    denied(
      `select ai_job_mutate('${f.id}','${randomUUID()}','receipt',${literal({ position: 0, output: { batchItems: [{ index: 0, state: "confirmed", providerId: "forged" }] } })});`,
      /Receipt does not match/,
    );
    sql(
      `select ai_job_mutate('${f.id}','${job.lease_token}','receipt',${literal({
        position: 0,
        output: {
          successful: true,
          batchItems: [
            { index: 0, state: "confirmed", providerId: "provider-a" },
            {
              index: 1,
              state: "failed",
              failure: "rate limit",
              retryEligible: false,
            },
          ],
        },
      })});`,
    );
    assert.equal(
      sql(`select status from ai_jobs where id='${f.id}';`),
      "blocked",
    );
    assert.equal(
      sql(
        `select string_agg(state,',' order by item_index) from ai_job_batch_items where job_id='${f.id}';`,
      ),
      "confirmed,failed",
    );
    sql(
      `select ai_job_mutate('${f.id}',null,'retry',${literal({ actor: scopeUser, organization: scopeOrg })});`,
    );
    const resumed = JSON.parse(sql("select ai_job_claim();"));
    denied(
      `select ai_job_mutate('${f.id}','${resumed.lease_token}','finish','{"status":"completed"}');`,
      /remain unverified/,
    );
    sql(
      `select ai_job_mutate('${f.id}','${resumed.lease_token}','plan',${literal({ step: { name: "Duplicate batch", toolkit: "project", employeeId: scopeFixture().job.employee_id, instruction: "Create requested records", arguments: f.action.args } })});select ai_job_mutate('${f.id}','${resumed.lease_token}','prepare',${literal({ action: f.action, hash: hash(f.action) })});select ai_job_mutate('${f.id}','${resumed.lease_token}','review');`,
    );
    const duplicate = approve(f);
    denied(
      dispatch(f.id, duplicate.lease_token, f.action),
      /already dispatched|already.*reserved/,
    );
    assert.equal(
      sql(`select external_actions from ai_jobs where id='${f.id}';`),
      "2",
    );
    const changedVersion = { ...f.action, version: "v-next" };
    sql(
      `select ai_job_mutate('${f.id}','${duplicate.lease_token}','prepare',${literal({ action: changedVersion, hash: hash(changedVersion) })});select ai_job_mutate('${f.id}','${duplicate.lease_token}','review');`,
    );
    const drift = approve(f, hash(changedVersion));
    denied(
      dispatch(f.id, drift.lease_token, changedVersion),
      /already dispatched|already.*reserved/,
    );
    cancel(f.id);
    for (const change of ["recipient", "record", "account", "operation"]) {
      const x = seed();
      const running = approve(x);
      const changed = structuredClone(x.action);
      if (change === "recipient")
        (changed.args.records as Record<string, unknown>[])[0].email =
          "different@example.test";
      if (change === "record")
        (changed.args.records as Record<string, unknown>[])[0].name =
          "UnrequestedRecord";
      if (change === "account") changed.accountId = "other-account";
      if (change === "operation") changed.tool = "PROJECT_BATCH_DELETE_TASKS";
      sql(
        `select ai_job_mutate('${x.id}','${running.lease_token}','prepare',${literal({ action: changed, hash: hash(changed) })});`,
      );
      denied(dispatch(x.id, running.lease_token, changed), /Fresh approval/);
      assert.equal(
        sql(`select count(*) from ai_job_batch_items where job_id='${x.id}';`),
        "0",
      );
      cancel(x.id);
    }
    const edited = seed();
    const updated = structuredClone(edited.action);
    (updated.args.records as Record<string, unknown>[])[0].name =
      "ExplicitlyEdited";
    updated.batch!.jobVersion = 2;
    sql(
      `select ai_job_mutate('${edited.id}',null,'edit',${literal({ actor: scopeUser, organization: scopeOrg, expectedHash: edited.state.pendingHash, arguments: updated.args, batch: updated.batch, newHash: hash(updated) })});`,
    );
    denied(
      `select ai_job_mutate('${edited.id}',null,'approve',${literal({ actor: scopeUser, organization: scopeOrg, expectedHash: edited.state.pendingHash })});`,
      /changed/,
    );
    const editedRunning = approve(edited, hash(updated));
    sql(dispatch(edited.id, editedRunning.lease_token, updated));
    assert.equal(
      sql(`select job_version from ai_jobs where id='${edited.id}';`),
      "2",
    );
    cancel(edited.id);
    const expired = seed();
    sql(
      `update ai_jobs set state=jsonb_set(state,'{approvalExpires}','"2000-01-01T00:00:00Z"') where id='${expired.id}';`,
    );
    denied(
      `select ai_job_mutate('${expired.id}',null,'approve',${literal({ actor: scopeUser, organization: scopeOrg, expectedHash: expired.state.pendingHash })});`,
      /expired/,
    );
    cancel(expired.id);
    const limited = seed(11);
    const limitRun = approve(limited);
    denied(
      dispatch(limited.id, limitRun.lease_token, limited.action),
      /configured change limits/,
    );
    assert.equal(
      sql(
        `select count(*) from ai_job_batch_items where job_id='${limited.id}';`,
      ),
      "0",
    );
    cancel(limited.id);
    const crashed = seed();
    const crashRun = approve(crashed);
    sql(dispatch(crashed.id, crashRun.lease_token, crashed.action));
    sql(
      `update ai_jobs set lease_until=now()-interval '1 second' where id='${crashed.id}';select ai_job_claim();`,
    );
    assert.equal(
      sql(`select status from ai_jobs where id='${crashed.id}';`),
      "uncertain",
    );
    assert.equal(
      sql(
        `select count(*) from ai_job_batch_items where job_id='${crashed.id}' and state='unknown';`,
      ),
      "2",
    );
    cancel(crashed.id);
    const reused = seed();
    const reusedRun = approve(reused);
    sql(dispatch(reused.id, reusedRun.lease_token, reused.action));
    sql(
      `select ai_job_mutate('${reused.id}','${reusedRun.lease_token}','receipt',${literal(
        {
          position: 0,
          output: {
            successful: true,
            batchItems: [
              { index: 0, state: "confirmed", providerId: "same-id" },
              { index: 1, state: "confirmed", providerId: "same-id" },
            ],
          },
        },
      )});`,
    );
    assert.equal(
      sql(
        `select count(*) from ai_job_batch_items where job_id='${reused.id}' and state='unknown';`,
      ),
      "2",
    );
    assert.equal(
      sql(`select status from ai_jobs where id='${reused.id}';`),
      "uncertain",
    );
    cancel(reused.id);
    const one = seed(1);
    const oneRun = approve(one);
    sql(dispatch(one.id, oneRun.lease_token, one.action));
    sql(
      `select ai_job_mutate('${one.id}','${oneRun.lease_token}','receipt',${literal({ position: 0, output: { successful: true, batchItems: [{ index: 0, state: "confirmed", providerId: "one-verified" }] } })});`,
    );
    const finishOne = JSON.parse(sql("select ai_job_claim();"));
    sql(
      `select ai_job_mutate('${one.id}','${finishOne.lease_token}','finish','{"status":"completed"}');`,
    );
    assert.equal(
      sql(`select status from ai_jobs where id='${one.id}';`),
      "completed",
    );
    console.log(
      JSON.stringify({
        status: "PASS",
        migrationsApplied: migrations.length,
        migrations,
        negativeAuthorizationCases: negativeCases,
        checks: [
          "atomic reservation",
          "recipient/record/account/operation binding",
          "stale approvals",
          "fresh edited-batch review",
          "expiry",
          "unchanged budgets",
          "partial receipt persistence",
          "duplicate prevention after restart",
          "uncertain outcomes",
          "single-item batches",
          "false-completion rejection",
          "RLS and RPC grants",
        ],
        externalProviderWrites: 0,
      }),
    );
  } finally {
    try {
      docker(["rm", "-f", name]);
    } catch {}
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
