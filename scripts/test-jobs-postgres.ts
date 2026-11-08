/** Disposable local SQL tests. No cloud credentials, provider calls, or customer writes. */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
const db = `agentos-jobs-test-db-${process.pid}`,
  rest = `agentos-jobs-test-rest-${process.pid}`;
const docker = (args: string[], input?: string) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
async function main() {
  try {
    docker([
      "run",
      "-d",
      "--name",
      db,
      "-e",
      "POSTGRES_PASSWORD=local-test-only",
      "-p",
      "127.0.0.1::5432",
      "postgres:17-alpine",
    ]);
    for (let i = 0; i < 40; i++) {
      try {
        docker(["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
        break;
      } catch {
        if (i === 39) throw new Error("Local PostgreSQL did not start.");
        await delay(500);
      }
    }
    for (const file of [
      "scripts/support/jobs-bootstrap.sql",
      "supabase/migrations/202610240001_foundation.sql",
      "supabase/migrations/202610300001_autonomous_jobs.sql",
      "supabase/migrations/202611030001_job_diagnostics.sql",
      "supabase/migrations/202611030002_billing_events.sql",
      "scripts/support/jobs-fixtures.sql",
      "supabase/migrations/202611060001_campaign_delivery.sql",
    ])
      docker(
        ["exec", "-i", db, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"],
        readFileSync(file, "utf8"),
      );
    const dbPort = docker(["port", db, "5432"]).split(":").at(-1)!;
    const server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    docker([
      "run",
      "-d",
      "--name",
      rest,
      "--network",
      "host",
      "-e",
      `PGRST_DB_URI=postgres://postgres:local-test-only@127.0.0.1:${dbPort}/postgres`,
      "-e",
      "PGRST_DB_ANON_ROLE=service_role",
      "-e",
      "PGRST_DB_SCHEMAS=public",
      "-e",
      "PGRST_JWT_SECRET=agentos-local-jobs-test-secret-at-least-32-chars",
      "-e",
      `PGRST_SERVER_PORT=${port}`,
      "-e",
      "PGRST_SERVER_HOST=127.0.0.1",
      "public.ecr.aws/supabase/postgrest:v14.18",
    ]);
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {}
      if (i === 39) throw new Error("Local PostgREST did not start.");
      await delay(500);
    }
    for (const file of [
      ...(process.env.CAMPAIGN_TEST_ONLY
        ? []
        : ["tests/jobs-postgres.test.ts"]),
      "tests/campaign-postgres.test.ts",
    ]) {
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", "--test", file],
        { stdio: "inherit", env: { ...process.env, JOBS_TEST_URL: url } },
      );
      if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        break;
      }
    }
  } finally {
    for (const name of [rest, db])
      try {
        docker(["rm", "-f", "-v", name]);
      } catch {}
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Local job tests failed",
  );
  process.exitCode = 1;
});
