import { randomUUID } from "node:crypto";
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
  const services = workflowServices(workerDatabase());
  const workerId = randomUUID();
  let stopped = false;
  process.on("SIGTERM", () => {
    stopped = true;
  });
  process.on("SIGINT", () => {
    stopped = true;
  });
  console.info("AgentOS workflow worker started. Polling durable queue.");
  while (!stopped) {
    store.heartbeat(workerId);
    try {
      if (!(await tick(store, services))) await delay(2000);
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
