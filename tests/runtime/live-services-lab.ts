import { writeFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
// Opt-in fake-provider laboratory. Never loads deployment env files.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { harness, orgA, userA } from "./harness";
import { fakePolicy, fakeBudgets } from "./fixtures/gateway";
import { liveServices } from "../../src/lib/runtime/alex/live";
import { interactiveTick } from "../../src/lib/runtime/alex/agent";
import { enqueue, claimTurn, stream } from "../../src/lib/runtime/alex/turns";
import type { Db, Queries } from "../../src/lib/runtime/db";
import type { Lease } from "../../src/lib/runtime/store";
import type { Reply } from "../../src/lib/runtime/gateway/types";
import type { Services } from "../../src/lib/runtime/dispatch";

async function main() {
  const cleanups: (() => Promise<void>)[] = [];
  const raw = await harness({ after: (fn) => cleanups.push(fn) });
  const wrap = (tx: Queries): Queries => ({
    async query(sql, values) {
      await delay(15);
      return tx.query(sql, values);
    },
  });
  const db: Db = {
    ...wrap(raw),
    transaction: (work) => raw.transaction((tx) => work(wrap(tx))),
  };
  const owner = {
    org: orgA,
    user: userA,
    agent: randomUUID(),
    conversation: randomUUID(),
  };
  const limits = {
    steps: 70,
    toolCalls: 90,
    externalActions: 35,
    runtimeMs: 280000,
    costMicros: 5000,
    parallelism: 3,
  };
  await db.query(
    "insert into public.agents(organization_id,id) values($1,$2)",
    [orgA, owner.agent],
  );
  await db.query(
    "insert into public.rt_chat_flags(org_id,enabled,limits,context_bytes) values($1,true,$2,12000)",
    [orgA, JSON.stringify(limits)],
  );
  const policy = structuredClone(fakePolicy);
  for (const model of [...policy.tiers.haiku, ...policy.tiers.sonnet]) {
    model.contextTokens = 250000;
    model.ceiling.request = 10;
    model.rates!.request = 2;
  }
  await db.query(
    "insert into public.rt_routing_policy(org_id,version,policy,budgets) values($1,2,$2,$3)",
    [orgA, JSON.stringify(policy), JSON.stringify(fakeBudgets)],
  );
  await db.query(
    `insert into public.rt_tool_catalog(org_id,toolkit,tool,version,schema,output_schema,output_shape,effect_hints,description,scope,cost_micros)
select $1,'records','LOOKUP_'||n,'1','{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}',
'{"type":"object","properties":{"data":{"type":"object","properties":{"id":{"type":"string"},"body":{"type":"string"}},"required":["id","body"]},"successful":{"type":"boolean"}},"required":["data","successful"]}',
'envelope','["readOnlyHint"]','lookup a record by identifier','records.LOOKUP_'||n,1 from generate_series(1,1458) n`,
    [orgA],
  );
  let accountReads = 0,
    accessChecks = 0,
    modelCalls = 0;
  const gateway: NonNullable<Services["gateway"]> = {
    async generate(g, _signal, onText) {
      modelCalls++;
      let text = "",
        toolCalls: Reply["toolCalls"] = [];
      if (g.schema?.properties && "clauses" in (g.schema.properties as object))
        text = JSON.stringify({ clauses: [1] });
      else if (g.schema)
        text = JSON.stringify({
          decision: g.messages.at(-1)!.content.includes("Remember")
            ? "remember"
            : "discuss",
          text: "Hello! How can I help?",
        });
      else if (g.messages.some((m) => m.role === "tool"))
        toolCalls = [
          { id: "finish", name: "finish", args: { kind: "action_report" } },
        ];
      else
        toolCalls = [
          {
            id: "read",
            name: g.tools.find((t) => t.name.startsWith("app_"))!.name,
            args: { id: "42" },
          },
          {
            id: "review",
            name: "review_operations",
            args: { intent: "ordinary" },
          },
        ];
      await delay(450);
      if (g.stream && text) onText?.(text.slice(0, -2));
      await delay(1350);
      if (g.stream && text) onText?.(text.slice(-2));
      return {
        text,
        toolCalls,
        finish: toolCalls.length ? "tool_calls" : "stop",
        model: g.model.id,
        provider: "fake",
        executionId: randomUUID(),
        usage: {
          input: 100,
          output: 20,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
        },
        reportedMicros: 2,
      };
    },
  };
  const ports = {
    gateway,
    verifyAccess: async () => {
      accessChecks++;
      await delay(200);
    },
    accounts: async () => {
      accountReads++;
      await delay(250);
      return [
        {
          id: "acct",
          slug: "records",
          status: "ACTIVE",
          authConfigId: "fake-config",
        },
      ];
    },
    applicationAccess: async () => {
      await delay(50);
    },
    permission: () => "read" as const,
  };
  const baseline = process.argv.includes("--baseline");
  let controller = interactiveTick;
  const baselineFile = baseline
    ? new URL(
        "../../src/lib/runtime/alex/_recovery-baseline-" + process.pid + ".ts",
        import.meta.url,
      )
    : null;
  const metrics: Record<string, number[]> = {
    hey_total: [],
    hey_first: [],
    memory_total: [],
    application_total: [],
    foreground_models: [],
  };
  try {
    if (baselineFile) {
      await writeFile(
        baselineFile,
        execFileSync("git", ["show", "8699ce7:src/lib/runtime/alex/agent.ts"], {
          encoding: "utf8",
        }),
        { flag: "wx" },
      );
      controller = (await import(baselineFile.href)).interactiveTick;
    }
    for (const kind of ["hey", "memory", "application"]) {
      for (let i = 0; i < 10; i++) {
        owner.conversation = randomUUID();
        const start = performance.now();
        const callsBefore = modelCalls;
        const id = await enqueue(db, owner, {
          agentId: owner.agent,
          conversationId: owner.conversation,
          requestId: randomUUID(),
          input:
            kind === "hey"
              ? "Hey"
              : kind === "memory"
                ? "Remember that I own Auvantra"
                : "Lookup record 42",
        });
        const lease = (await claimTurn(db, orgA, id, "fake-worker"))!;
        assert.ok(lease);
        const beforeInventory = accountReads;
        const services = await liveServices(db, lease, false, false, ports);
        if (kind !== "application")
          assert.equal(
            accountReads,
            beforeInventory,
            "conversation setup must not retrieve Composio accounts",
          );
        services.provider = {
          async execute() {
            await delay(250);
            return {
              summary: { successful: true, data: { id: "42", body: "record" } },
              costMicros: 1,
            };
          },
        };
        services.resolveIdentifiers = async ({ args }) => ({
          args,
          injected: {},
          sanitized: {},
          mutated: false,
        });
        // Cached routing metadata is optional. Explicit application work enters T1
        // in this controlled lab so cold intent quality is not part of its score.
        if (kind === "application")
          await db.query(
            "update public.rt_runs set tier='T1' where org_id=$1 and id=$2",
            [orgA, id],
          );
        if (kind === "application") {
          await services.prepareCapabilities!();
          await db.query(
            "update public.rt_chat_turns set stage='think',messages=$3 where org_id=$1 and id=$2",
            [
              orgA,
              id,
              JSON.stringify([{ role: "user", content: "Lookup record 42" }]),
            ],
          );
        }
        let first = 0;
        const response = stream(
          db,
          owner,
          id,
          "0",
          new Request("http://localhost/fake-stream"),
        );
        const delivered = (async () => {
          const reader = response.body!.getReader(),
            decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop()!;
            for (const line of lines) {
              const frame = JSON.parse(line);
              if (!first && frame.type === "delta" && frame.text)
                first = performance.now();
            }
          }
        })();
        let status = "running";
        for (let tick = 0; tick < 20 && status === "running"; tick++)
          status = await controller(db, lease, services);
        assert.equal(status, "completed");
        await delivered;
        metrics[
          kind === "hey"
            ? "hey_total"
            : kind === "memory"
              ? "memory_total"
              : "application_total"
        ].push(performance.now() - start);
        if (kind === "hey") {
          metrics.hey_first.push(first - start);
          metrics.foreground_models.push(modelCalls - callsBefore);
          assert.equal(modelCalls - callsBefore, 1);
        }
        if (kind === "memory")
          assert.equal(modelCalls - callsBefore, baseline ? 2 : 1);
      }
    }
    const p95 = (values: number[]) =>
      Math.round(
        [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
      );
    const report = {
      variant: baseline ? "baseline controller" : "updated controller",
      samples: 10,
      catalog_tools: 1458,
      fake_db_operation_ms: 15,
      fake_model_first_ms: 450,
      fake_model_total_ms: 1800,
      fake_account_ms: 250,
      fake_access_ms: 200,
      ...Object.fromEntries(
        Object.entries(metrics).map(([k, v]) => [k + "_p95", p95(v)]),
      ),
      accountReads,
      accessChecks,
    };
    console.log("LATENCY_REPORT " + JSON.stringify(report));
    if (!baseline) {
      assert.ok(p95(metrics.hey_first) < 2000);
      assert.ok(p95(metrics.hey_total) < 5000);
      assert.ok(p95(metrics.application_total) < 15000);
    }
  } finally {
    for (const close of cleanups.reverse()) await close();
    if (baselineFile) await rm(baselineFile, { force: true });
  }
}
main().catch((error) => {
  console.error(
    "LAB_FAILED",
    error instanceof Error ? error.message : "unknown",
  );
  process.exitCode = 1;
});
