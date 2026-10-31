import { autonomousServices } from "../src/lib/jobs/services";
import { JobStore } from "../src/lib/jobs/store";
import { tickJob } from "../src/lib/jobs/engine";
import { scheduleJobs } from "../src/lib/jobs/scheduler";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tick } from "../src/lib/workflows/engine";
import {
  workflowStore,
  workflowServices,
  workerDatabase,
} from "../src/lib/workflows/services";
async function main() {
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME)
    throw new Error(
      "Workflow workers require a persistent host and a shared AGENTOS_DATA_DIR, not a serverless function.",
    );
  const store = workflowStore();
  const database = workerDatabase();
  const services = workflowServices(database);
  const jobs = new JobStore(database);
  const jobServices = autonomousServices(database);
  let lastJobsWarning = 0;
  const workerId = randomUUID();
  let stopped = false;
  process.on("SIGTERM", () => {
    stopped = true;
  });
  process.on("SIGINT", () => {
    stopped = true;
  });
  const fingerprint = createHash("sha256");
  for (const file of [
    "src/lib/workflows/engine.ts",
    "src/lib/workflows/services.ts",
    "src/lib/workflows/evidence.ts",
    "src/lib/workflows/tool-contract.ts",
    "src/lib/workflows/mail-policy.ts",
    "src/lib/workflows/receipts.ts",
    "src/lib/workflows/store.ts",
    "src/lib/jobs/engine.ts",
    "src/lib/jobs/gmail-source.ts",
    "src/lib/jobs/store.ts",
    "src/lib/jobs/services.ts",
    "src/lib/jobs/context.ts",
    "src/lib/jobs/definition.ts",
    "src/lib/jobs/scheduler.ts",
  ])
    fingerprint.update(readFileSync(file));
  console.info(
    `AgentOS workflow worker started. Runtime ${fingerprint.digest("hex").slice(0, 16)}. Polling durable queue.`,
  );
  while (!stopped) {
    store.heartbeat(workerId);
    try {
      const legacyWork = await tick(store, services);
      let jobWork = false;
      try {
        await scheduleJobs(database);
        jobWork = await tickJob(jobs, jobServices);
      } catch (error) {
        if (Date.now() - lastJobsWarning > 60000) {
          console.error(
            error instanceof Error ? error.message : "Job storage unavailable.",
          );
          lastJobsWarning = Date.now();
        }
      }
      if (!legacyWork && !jobWork) await delay(2000);
    } catch {
      console.error("Workflow queue unavailable; retrying in 5 seconds.");
      await delay(5000);
    }
  }
  store.database
    .prepare("DELETE FROM wf_worker_health WHERE id=?")
    .run(workerId);
  console.info(
    "Workflow worker stopped after finishing its current operation.",
  );
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Workflow worker startup failed.",
  );
  process.exitCode = 1;
});
