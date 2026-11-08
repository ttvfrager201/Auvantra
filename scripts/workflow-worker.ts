import { bulkCampaignSendingEnabled } from "../src/lib/mail-capability-policy";
import { CampaignStore } from "../src/lib/campaigns/store";
import { tickCampaign } from "../src/lib/campaigns/engine";
import { campaignProvider } from "../src/lib/campaigns/provider";
import { tickChatContinuation } from "../src/lib/chat-continuation-worker";
import { autonomousServices } from "../src/lib/jobs/services";
import { JobStore } from "../src/lib/jobs/store";
import { tickJob } from "../src/lib/jobs/engine";
import { scheduleJobs } from "../src/lib/jobs/scheduler";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { QueueHealth } from "../src/lib/queue-health";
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
  const delivery = new CampaignStore(database);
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
  const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = `${directory}/${entry.name}`;
      return entry.isDirectory()
        ? sourceFiles(file)
        : /\.tsx?$/.test(file)
          ? [file]
          : [];
    });
  const runtimeFiles = [
    ...sourceFiles("src/lib"),
    "scripts/workflow-worker.ts",
  ].sort();
  const health = new QueueHealth(store.database);
  const heartbeat = setInterval(() => {
    try {
      store.heartbeat(workerId);
    } catch {
      console.error(
        "Worker heartbeat could not be persisted; check shared storage.",
      );
    }
  }, 10000);
  heartbeat.unref();
  const runtimeFingerprint = () => {
    const fingerprint = createHash("sha256");
    for (const file of runtimeFiles) fingerprint.update(readFileSync(file));
    return fingerprint.digest("hex").slice(0, 16);
  };
  const loadedRuntime = runtimeFingerprint();
  console.info(
    `AgentOS workflow worker started. Runtime ${loadedRuntime}. Polling durable queue.`,
  );
  while (!stopped) {
    // Reload only between durable operations: never interrupt an in-flight external action.
    if (runtimeFingerprint() !== loadedRuntime) {
      store.database
        .prepare("DELETE FROM wf_worker_health WHERE id=?")
        .run(workerId);
      console.info(
        "Worker source changed. Reloading safely between operations.",
      );
      if (process.execve) {
        const env = Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        );
        process.execve(
          process.execPath,
          [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
          env as NodeJS.ProcessEnv,
        );
      }
      process.exitCode = 75;
      return;
    }
    store.heartbeat(workerId);
    // Each queue gets its own bounded slice. A slow or broken continuation must
    // not prevent schedules, jobs or legacy workflows from being consumed.
    const queues = [
      ["chat", () => tickChatContinuation(database)],
      [
        "campaigns",
        () =>
          bulkCampaignSendingEnabled
            ? tickCampaign(delivery, campaignProvider)
            : Promise.resolve(false),
      ],
      ["legacy", () => tick(store, services)],
      [
        "jobs",
        async () => {
          await scheduleJobs(database);
          return tickJob(jobs, jobServices);
        },
      ],
    ] as const;
    const results = await Promise.allSettled(
      queues.map(async ([name, consume]) => {
        health.started(name);
        try {
          const worked = await consume();
          health.finished(name);
          return worked;
        } catch (error) {
          health.failed(name);
          if (Date.now() - lastJobsWarning > 60000) {
            console.error(
              `The ${name} queue is unavailable; durable state is retained.`,
            );
            lastJobsWarning = Date.now();
          }
          return false;
        }
      }),
    );
    if (!results.some((r) => r.status === "fulfilled" && r.value))
      await delay(2000);
  }
  clearInterval(heartbeat);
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
