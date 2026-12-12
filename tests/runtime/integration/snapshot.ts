import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
export async function verifySnapshotCli(
  c: PoolClient,
  o: { org: string; user: string },
) {
  const dir = await mkdtemp(join(tmpdir(), "rt-snapshot-")),
    file = join(dir, "legacy.sqlite"),
    auth = join(dir, "authority.json"),
    wid = randomUUID(),
    agent = randomUUID(),
    rid = randomUUID();
  try {
    const db = new DatabaseSync(file);
    try {
      db.exec(
        "create table organizations(id text primary key);create table users(id text primary key)",
      );
      db.prepare("insert into organizations values(?)").run(o.org);
      db.prepare("insert into users values(?)").run(o.user);
      db.exec(await readFile("migrations/001_workflow_engine.sql", "utf8"));
      db.prepare(
        "insert into wf_definitions values(?,?,?,?,?,'paused',1,300000,1,1)",
      ).run(wid, o.org, o.user, agent, "Synthetic workflow");
      db.prepare("insert into wf_versions values(?,1,?,1)").run(
        wid,
        JSON.stringify({
          execution: "agent",
          schedule: {
            kind: "interval",
            minutes: 5,
            timezone: "America/New_York",
          },
        }),
      );
      db.prepare(
        "insert into wf_runs(id,workflow_id,version,org_id,user_id,employee_id,status,request_key,available_at,created_at) values(?,?,1,?,?,?,'failed','schedule:300000',1,1)",
      ).run(rid, wid, o.org, o.user, agent);
      db.prepare(
        "insert into wf_step_runs values(?,0,?,'dispatched',?,null,1)",
      ).run(
        rid,
        agent,
        JSON.stringify({
          write: true,
          tool: "CREATE",
          accountId: "synthetic-account",
          version: "1",
        }),
      );
      db.prepare("insert into wf_authorizations values(?,1,?,1)").run(
        wid,
        o.user,
      );
      db.prepare("insert into wf_events values('unattributed',1)").run();
    } finally {
      db.close();
    }
    await writeFile(
      auth,
      JSON.stringify({
        ...o,
        grants: [],
        scopes: [],
        limits: {
          steps: 10,
          parallelism: 1,
          toolCalls: 5,
          costMicros: 100,
          runtimeMs: 20000,
          externalActions: 2,
        },
      }),
    );
    const cli = async (...opts: string[]) =>
      JSON.parse(
        (
          await promisify(execFile)(process.execPath, [
            "--import",
            "tsx",
            "scripts/runtime-automation-backfill.ts",
            "--org",
            o.org,
            "--user",
            o.user,
            "--sqlite",
            file,
            "--authority",
            auth,
            ...opts,
          ])
        ).stdout,
      );
    const count = async () =>
      Number(
        (
          await c.query(
            "select count(*) n from public.rt_automation_imports where org_id=$1",
            [o.org],
          )
        ).rows[0].n,
      );
    assert.equal((await cli()).mode, "dry-run");
    assert.equal(await count(), 0);
    assert.equal((await cli("--apply")).counts.unknown, 1);
    const n = await count();
    assert.ok(n >= 4);
    assert.equal((await cli("--apply")).counts.already_imported, n);
    assert.equal((await cli("--verify")).unattributedDeliveries, 1);
    assert.equal(await count(), n);
    assert.equal(
      (
        await c.query(
          "select count(*) n from public.rt_effects where org_id=$1 and status='unknown'",
          [o.org],
        )
      ).rows[0].n,
      "1",
    );
    assert.equal(
      (
        await c.query(
          "select count(*) n from public.rt_spend_attempts where org_id=$1",
          [o.org],
        )
      ).rows[0].n,
      "0",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
