import { durableToolData } from "../src/lib/receipt-data";
import { compactHistory } from "../src/lib/jobs/context";
import { processData } from "../src/lib/workflows/processing";
/** Synthetic in-process ablation. No Gemini or provider network calls. */
import { performance } from "node:perf_hooks";
import { writeFileSync } from "node:fs";
import { tickJob } from "../src/lib/jobs/engine";
import { WorkflowFault } from "../src/lib/workflows/engine";
import { executionDiagnostic } from "../src/lib/execution-diagnostic";
import { recoveryFixture } from "../tests/support/agent-recovery-fixture";
async function run(ablate: boolean) {
  const f = recoveryFixture();
  if (ablate) f.ablatePreparedReuse();
  f.setDecision((context) =>
    context.previousSteps.some((s: any) => s.status === "completed")
      ? { kind: "complete", summary: "Read records" }
      : {
          kind: "action",
          explanation: "Read records",
          step: f.step("CRM_LIST_CONTACTS", { limit: 5 }),
        },
  );
  f.setExecute(async (action) => {
    if (f.calls.executions === 1)
      throw new WorkflowFault(
        "Temporary outage",
        true,
        false,
        0,
        executionDiagnostic(
          { status: 503, message: "Temporary outage" },
          action,
        ),
      );
    return {
      successful: true,
      logId: "synthetic",
      data: { contacts: [{ id: "contact", email: "synthetic@example.test" }] },
    };
  });
  const started = performance.now();
  await tickJob(f.store, f.runtime);
  f.advance(60000);
  await tickJob(f.store, { ...f.runtime });
  await tickJob(f.store, f.runtime);
  return {
    ...f.calls,
    status: f.job.status,
    inProcessMs: performance.now() - started,
  };
}
async function main() {
  // Warm the local module paths; then compare 30 independent synthetic jobs.
  await run(false);
  const baseline = [],
    repaired = [];
  for (let i = 0; i < 30; i++) {
    baseline.push(await run(true));
    repaired.push(await run(false));
  }
  const summarize = (rows: Awaited<ReturnType<typeof run>>[]) => ({
    runs: rows.length,
    completed: rows.filter((r) => r.status === "completed").length,
    modelRequestsPerJob: rows[0].models,
    toolCallsPerJob: rows[0].executions,
    preparationsPerJob: rows[0].preparations,
    medianInProcessMs: [...rows.map((r) => r.inProcessMs)].sort(
      (a, b) => a - b,
    )[Math.floor(rows.length / 2)],
  });
  const records = Array.from({ length: 5000 }, (_, i) => ({
    id: `record-${i}`,
    amount: 2,
  }));
  const receipt = durableToolData({ records });
  const context = compactHistory(
    [
      {
        position: 0,
        status: "completed",
        action: { tool: "CRM_LIST_CONTACTS", toolkit: "crm", write: false },
        output: { successful: true, ...receipt },
      },
    ],
    2000,
  );
  const report = {
    generatedAt: new Date().toISOString(),
    scope:
      "Synthetic temporary CRM read failure, cooldown, replacement worker, verified completion. Baseline disables only prepared-read reuse. No real provider or Gemini calls.",
    baseline: summarize(baseline),
    repaired: summarize(repaired),
    deterministicDataset: {
      rows: records.length,
      durableDataBytes: Buffer.byteLength(JSON.stringify(receipt.data)),
      modelProjectionBytes: Buffer.byteLength(JSON.stringify(context)),
      sum: processData({
        operation: "sum",
        input: (receipt.data as { records: unknown[] }).records,
        path: "amount",
        operator: "eq",
      }),
      modelCallsForAggregation: 0,
    },
    realGeminiTokenUsage: null,
    realGeminiCost: null,
    realProviderLatencyMs: null,
  };
  writeFileSync(
    "docs/agent-recovery-benchmark.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}
void main();
