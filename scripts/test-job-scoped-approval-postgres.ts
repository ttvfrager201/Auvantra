/** Disposable local PostgreSQL only. No provider requests or real app records. */
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  scopeFixture,
  scopeOrg,
  scopeUser,
} from "../tests/support/job-scope-fixture";
import { jobApprovalRules } from "../src/lib/jobs/approval-rules";
import { buildJobApproval } from "../src/lib/jobs/scoped-approval";
import { hash, dispatchHash } from "../src/lib/workflows/store";
import type { Action } from "../src/lib/workflows/schema";
const name = `agentos-job-approval-${process.pid}`;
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
function denied(input: string, pattern: RegExp) {
  try {
    sql(input);
  } catch (error) {
    assert.match(
      String((error as { stderr?: string }).stderr || error),
      pattern,
    );
    return;
  }
  throw new Error("Unauthorized SQL operation unexpectedly succeeded");
}
function seed(transform?: (fixture: ReturnType<typeof scopeFixture>) => void) {
  const f = scopeFixture();
  f.action.args.board_id = `board-${f.job.id}`;
  for (const step of f.history)
    step.action!.args!.board_id = f.action.args.board_id;
  transform?.(f);
  f.job.state.pendingHash = hash(f.action);
  f.job.state.planned = {
    ...f.job.state.planned!,
    toolkit: f.action.toolkit,
    tool: f.action.tool,
    instruction: f.job.objective,
    arguments: f.action.args,
  };
  const preview = buildJobApproval(f.job, f.history);
  sql(
    `insert into ai_jobs(id,organization_id,user_id,employee_id,objective,mode,status,definition,state,request_key,cursor,tool_calls,external_actions) values('${f.job.id}','${scopeOrg}','${scopeUser}','${f.job.employee_id}',${literal(f.job.objective)}#>>'{}','review','waiting_approval',${literal(f.job.definition)},${literal(f.job.state)},'${randomUUID()}',2,3,2);`,
  );
  for (const step of f.history)
    sql(
      `insert into ai_job_steps(job_id,position,organization_id,user_id,status,action,output,dispatch_token) values('${f.job.id}',${step.position},'${scopeOrg}','${scopeUser}','completed',${literal(step.action)},${literal(step.output)},'${step.dispatch_token}');`,
    );
  sql(
    `insert into ai_job_steps(job_id,position,organization_id,user_id,status,step,action) values('${f.job.id}',2,'${scopeOrg}','${scopeUser}','prepared',${literal(f.job.state.planned)},${literal(f.action)});`,
  );
  return { ...f, ...preview };
}
function approve(f: ReturnType<typeof seed>) {
  return JSON.parse(
    sql(
      `select ai_job_approve_scope('${f.job.id}','${scopeUser}','${scopeOrg}','${f.job.state.pendingHash}',${literal(f.manifest)},'${f.manifestHash}');`,
    ),
  );
}
function claim(id: string) {
  return JSON.parse(sql(`select ai_job_claim();`));
}
function prepare(id: string, token: string, action: Action) {
  sql(
    `select ai_job_mutate('${id}','${token}','plan',${literal({ step: { name: "Create approved item", employeeId: "30000000-0000-4000-8000-000000000001", toolkit: action.toolkit, tool: action.tool, instruction: "Create approved item", arguments: action.args, approval: true } })});select ai_job_mutate('${id}','${token}','prepare',${literal({ action, hash: hash(action) })});`,
  );
}
function matches(id: string, action: Action) {
  return (
    sql(
      `select ai_job_scope_matches('${id}','${scopeUser}','${scopeOrg}',${literal(action)});`,
    ) === "t"
  );
}
function dispatch(id: string, token: string, action: Action) {
  return `select ai_job_mutate('${id}','${token}','dispatch',${literal({ fingerprint: dispatchHash(action) })});`;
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
        if (i === 39) throw new Error("Local PostgreSQL startup failed");
        await delay(500);
      }
    }
    for (const file of [
      "tests/support/jobs-bootstrap.sql",
      "supabase/migrations/202610240001_foundation.sql",
      "supabase/migrations/202610300001_autonomous_jobs.sql",
      "supabase/migrations/202611030001_job_diagnostics.sql",
      "tests/support/jobs-fixtures.sql",
      "supabase/migrations/202611060001_campaign_delivery.sql",
      "supabase/migrations/202611070001_intent_safety.sql",
      "supabase/migrations/202611070003_job_scoped_approval.sql",
    ])
      sql(readFileSync(file, "utf8"));
    const f = seed();
    denied(
      `select ai_job_approve_scope('${f.job.id}','10000000-0000-4000-8000-000000000002','${scopeOrg}','${f.job.state.pendingHash}',${literal(f.manifest)},'x');`,
      /access denied/,
    );
    denied(
      `select ai_job_approve_scope('${f.job.id}','${scopeUser}','20000000-0000-4000-8000-000000000002','${f.job.state.pendingHash}',${literal(f.manifest)},'x');`,
      /access denied/,
    );
    for (const spec of [
      { ...f.manifest, jobVersion: 2 },
      { ...f.manifest, tool: "MONDAY_INVITE_USERS" },
    ])
      denied(
        `select ai_job_approve_scope('${f.job.id}','${scopeUser}','${scopeOrg}','${f.job.state.pendingHash}',${literal(spec)},'x');`,
        /scope changed|registered routine/,
      );
    approve(f);
    let j = claim(f.job.id);
    assert.equal(j.id, f.job.id);
    assert.ok(matches(j.id, f.action));
    const command = dispatch(j.id, j.lease_token, f.action);
    const asyncExec = promisify(execFile);
    const races = await Promise.allSettled(
      [1, 2].map(() =>
        asyncExec("docker", [
          "exec",
          name,
          "psql",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
          "-v",
          "ON_ERROR_STOP=1",
          "-Atq",
          "-c",
          command,
        ]),
      ),
    );
    assert.equal(races.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      sql(
        `select used_count from ai_job_approval_grants where job_id='${j.id}' and status='active';`,
      ),
      "1",
    );
    sql(
      `select ai_job_mutate('${j.id}','${j.lease_token}','receipt',${literal({ position: 2, output: { successful: true, logId: "mock-Employee3", data: { id: "mock-item-3" } } })});`,
    );
    // A new process and lease resumes the same durable scope; each next operation is exact.
    for (let n = 4; n <= 20; n++) {
      j = claim(f.job.id);
      assert.equal(j.id, f.job.id);
      const action = {
        ...f.action,
        args: { ...f.action.args, item_name: `Employee${n}` },
      };
      prepare(j.id, j.lease_token, action);
      assert.ok(matches(j.id, action));
      sql(dispatch(j.id, j.lease_token, action));
      sql(
        `select ai_job_mutate('${j.id}','${j.lease_token}','receipt',${literal({ position: n - 1, output: { successful: true, logId: `mock-${n}`, data: { id: `mock-item-${n}` } } })});`,
      );
    }
    assert.equal(
      sql(
        `select used_count from ai_job_approval_grants where job_id='${f.job.id}' and status='active';`,
      ),
      "18",
    );
    assert.equal(
      sql(
        `select count(*) from ai_job_approval_uses where job_id='${f.job.id}';`,
      ),
      "18",
    );
    j = claim(f.job.id);
    prepare(j.id, j.lease_token, f.action);
    assert.equal(matches(j.id, f.action), false);
    denied(dispatch(j.id, j.lease_token, f.action), /Fresh approval/);
    sql(
      `select ai_job_mutate('${j.id}','${j.lease_token}','finish','{"status":"completed"}');`,
    );
    assert.equal(
      sql(`select status from ai_job_approval_grants where job_id='${j.id}';`),
      "expired",
    );
    for (const change of [
      "board",
      "account",
      "content",
      "extra",
      "operation",
      "expiration",
      "cancel",
      "version",
      "edit",
      "uncertain",
    ]) {
      const x = seed();
      approve(x);
      let running = claim(x.job.id);
      assert.equal(running.id, x.job.id);
      let action = { ...x.action, args: { ...x.action.args } };
      if (change === "board") action.args.board_id = "other-board";
      if (change === "account") action.accountId = "other-account";
      if (change === "content") action.args.group_id = "changed-group";
      if (change === "extra") action.args.item_name = "Employee21";
      if (change === "operation") action.tool = "MONDAY_INVITE_USERS";
      if (change === "expiration")
        sql(
          `update ai_job_approval_grants set expires_at=now()-interval '1 second' where job_id='${x.job.id}';`,
        );
      if (change === "cancel")
        sql(
          `select ai_job_mutate('${x.job.id}',null,'cancel',${literal({ actor: scopeUser, organization: scopeOrg })});`,
        );
      if (change === "version")
        sql(
          `update ai_jobs set definition=jsonb_set(definition,'{purpose}','"Changed request"') where id='${x.job.id}';`,
        );
      if (change === "edit") {
        sql(
          `select ai_job_mutate('${x.job.id}','${running.lease_token}','review');select ai_job_mutate('${x.job.id}',null,'edit',${literal({ actor: scopeUser, organization: scopeOrg, expectedHash: x.job.state.pendingHash, arguments: { ...action.args, group_id: "edited" }, newHash: "edited-hash" })});`,
        );
      }
      if (change === "uncertain") {
        sql(dispatch(x.job.id, running.lease_token, x.action));
        sql(
          `update ai_jobs set lease_until=now()-interval '1 second' where id='${x.job.id}';select ai_job_claim();`,
        );
        assert.equal(
          sql(`select status from ai_jobs where id='${x.job.id}';`),
          "uncertain",
        );
        assert.equal(
          sql(
            `select count(*) from ai_job_approval_uses where job_id='${x.job.id}';`,
          ),
          "1",
        );
      }
      assert.equal(matches(x.job.id, action), false, change);
      if (!["cancel", "edit", "uncertain"].includes(change)) {
        prepare(x.job.id, running.lease_token, action);
        denied(
          dispatch(x.job.id, running.lease_token, action),
          /Fresh approval/,
        );
        sql(
          `select ai_job_mutate('${x.job.id}',null,'cancel',${literal({ actor: scopeUser, organization: scopeOrg })});`,
        );
      } else if (change === "edit")
        sql(
          `select ai_job_mutate('${x.job.id}',null,'cancel',${literal({ actor: scopeUser, organization: scopeOrg })});`,
        );
    }
    assert.equal(
      sql(
        "select has_function_privilege('authenticated','public.ai_job_approve_scope(uuid,uuid,uuid,text,jsonb,text)','execute');",
      ),
      "f",
    );
    assert.equal(
      sql(
        "select has_function_privilege('anon','public.ai_job_scope_matches(uuid,uuid,uuid,jsonb)','execute');",
      ),
      "f",
    );
    const dbRules = JSON.parse(
      sql(
        "select jsonb_object_agg(tool,jsonb_build_object('toolkit',toolkit,'resourceGroups',resource_groups,'nameField',name_field,'deniedArguments',denied_arguments)) from ai_job_safe_operations;",
      ),
    );
    for (const [tool, rule] of Object.entries(jobApprovalRules))
      assert.deepEqual(dbRules[tool], {
        toolkit: rule.toolkit,
        resourceGroups: rule.resourceGroups,
        nameField: rule.nameField || null,
        deniedArguments: rule.deniedArguments || [],
      });
    for (const [toolkit, tool, nameField, prefix, target] of [
      [
        "github",
        "GITHUB_CREATE_ISSUE",
        "title",
        "Issue",
        { owner: "acme", repo: "approved-issues" },
      ],
      [
        "asana",
        "ASANA_CREATE_TASK",
        "name",
        "Task",
        { project_id: "approved-project" },
      ],
      [
        "todoist",
        "TODOIST_CREATE_TASK",
        "content",
        "Task",
        { project_id: "approved-project" },
      ],
      [
        "trello",
        "TRELLO_CREATE_CARD",
        "name",
        "Card",
        { idList: "approved-list" },
      ],
      [
        "googlecalendar",
        "GOOGLECALENDAR_CREATE_EVENT",
        "summary",
        "Event",
        { calendar_id: "approved-calendar" },
      ],
    ] as const) {
      const x = seed((f) => {
        f.job.objective = `Create 20 records in ${toolkit}, named ${prefix}1 through ${prefix}20.`;
        f.job.definition = {
          ...f.job.definition,
          originalObjective: f.job.objective,
          purpose: f.job.objective,
          accounts: [{ toolkit, accountId: `${toolkit}-account` }],
        };
        Object.assign(f.action, {
          toolkit,
          tool,
          accountId: `${toolkit}-account`,
          args: { ...target, [nameField]: `${prefix}3` },
        });
        f.history.forEach((step, i) => {
          step.action = {
            ...f.action,
            args: { ...target, [nameField]: `${prefix}${i + 1}` },
          };
        });
      });
      approve(x);
      const running = claim(x.job.id);
      assert.equal(running.id, x.job.id);
      assert.ok(matches(x.job.id, x.action));
      sql(dispatch(x.job.id, running.lease_token, x.action));
      sql(
        `select ai_job_mutate('${x.job.id}','${running.lease_token}','receipt',${literal({ position: 2, output: { successful: true, logId: `mock-${toolkit}`, data: { id: "mock-created-record" } } })});`,
      );
      const restarted = claim(x.job.id);
      const scope = JSON.parse(
        sql(
          `select ai_job_approval_scope('${x.job.id}','${scopeUser}','${scopeOrg}');`,
        ),
      );
      assert.equal(scope.consumed_operations.length, 1);
      assert.equal(scope.used_count, 1);
      assert.deepEqual(restarted.approved_limits, x.manifest.limits);
      sql(
        `select ai_job_mutate('${x.job.id}','${restarted.lease_token}','end_scope');`,
      );
      assert.equal(
        sql(
          `select status from ai_job_approval_grants where job_id='${x.job.id}';`,
        ),
        "expired",
      );
      sql(
        `select ai_job_mutate('${x.job.id}',null,'cancel',${literal({ actor: scopeUser, organization: scopeOrg })});`,
      );
    }
    console.log(
      "PASS: exact 18-item approval, atomic concurrent dispatch, restart, operation limits, duplicate prevention, board/account/content/type/version isolation, expiry, edits, cancellation and uncertain-write no-replay. Cross-app registry, GitHub, Asana, Todoist, Trello and private calendar operations passed. Zero external provider operations.",
    );
  } finally {
    try {
      docker(["rm", "-f", name]);
    } catch {
      /* preserve test failure */
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
