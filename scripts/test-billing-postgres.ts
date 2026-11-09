/** Real PostgreSQL, disposable Docker database. No external provider or cloud writes. */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const name = `auvantra-billing-test-${process.pid}`;
const docker = (args: string[], input?: string) =>
  execFileSync("docker", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
const sql = (input: string) =>
  docker(
    ["exec", "-i", name, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"],
    input,
  );
async function main() {
  try {
    docker([
      "run",
      "-d",
      "--name",
      name,
      "-e",
      "POSTGRES_PASSWORD=local-test-only",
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
        await delay(500);
      }
    }
    sql(readFileSync("supabase/tests/billing-bootstrap.sql", "utf8"));
    sql(
      "alter table auth.users add column email text; alter table auth.users add column email_confirmed_at timestamptz;",
    );
    for (const file of readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      try {
        sql(readFileSync(`supabase/migrations/${file}`, "utf8"));
      } catch (e) {
        throw new Error(`Migration failed: ${file}`, { cause: e });
      }
    }
    sql(readFileSync("supabase/tests/billing.sql", "utf8"));
    sql(readFileSync("supabase/tests/billing-plan-limits.sql", "utf8"));
    sql(readFileSync("supabase/tests/free-tier.sql", "utf8"));
    for (const plan of ["starter", "pro", "business"]) {
      const [org, actor, limit] = sql(
        `select s.organization_id || ',' || o.owner_id || ',' || p.work_credits from public.subscriptions s join public.billing_plan_catalog p on p.id=s.plan_id join public.organizations o on o.id=s.organization_id where s.stripe_customer_id='cus_boundary_${plan}'`,
      )
        .split("\n")
        .map((line) => line.trim())
        .find((line) => /^[0-9a-f-]{36},[0-9a-f-]{36},[0-9]+$/.test(line))!
        .split(",");
      const parallel = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) =>
          promisify(execFile)("docker", [
            "exec",
            name,
            "psql",
            "-U",
            "postgres",
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            `select public.ai_reserve_allowance('${org}','${actor}','work_credits','parallel-${i}',1,${limit},current_date+96,'test')`,
          ]),
        ),
      );
      assert.equal(
        parallel.filter((result) => result.status === "fulfilled").length,
        3,
        `${plan}: only three reservations can succeed with three credits remaining`,
      );
      for (const result of parallel) {
        if (result.status === "rejected")
          assert.match(String(result.reason.stderr), /USAGE_LIMIT_REACHED/);
      }
      console.log(
        `PASS: ${plan} exact monthly boundaries, employee capacity, cycle reset and parallel reservations`,
      );
    }
    console.log(
      "PASS: all migrations; free and paid billing, quota, idempotency, settlement, RLS and subscription tests",
    );
  } finally {
    try {
      docker(["rm", "-f", "-v", name]);
    } catch {}
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
