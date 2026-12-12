import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chat, type Boundary } from "../../src/lib/runtime/gateway/chat";
import { reconcileBilling } from "../../src/lib/runtime/gateway/accounting";
import {
  loadPolicy,
  tierFor,
  type Config,
  type Generation,
  type Transport,
} from "../../src/lib/runtime/gateway/policy";
import {
  BudgetExhausted,
  ProviderFault,
  OutcomeUnknown,
  unknownUsage,
  type ChatInput,
  type Reply,
} from "../../src/lib/runtime/gateway/types";
import { createRun, claim, type Lease } from "../../src/lib/runtime/store";
import type { Db } from "../../src/lib/runtime/db";
import { harness, orgA, userA } from "./harness";
import { fakeBudgets, fakePolicy, fakeModel } from "./fixtures/gateway";
import { margin } from "../../src/lib/runtime/gateway/margin";
import planLimits from "../../src/lib/runtime/gateway/plan-spending.json";

const request: ChatInput = {
  operation: "test",
  purpose: "extract",
  risk: "low",
  messages: [{ role: "user", content: "verified context" }],
};
test("Subscription ceilings enforce every tier before dispatch even with higher workspace limits", async (t) => {
  const b = await setup(t, undefined, 10000000);
  for (const [plan, limits] of Object.entries(planLimits)) {
    await b.db.query("update public.organizations set plan_id=$2 where id=$1", [
      orgA,
      plan,
    ]);
    const policy = structuredClone(fakePolicy);
    policy.tiers.haiku[0].ceiling.request = limits.defaultRunMicros + 1;
    await b.db.query(
      "insert into public.rt_routing_policy(org_id,version,policy,budgets) select $1,max(version)+1,$2,$3 from public.rt_routing_policy where org_id=$1",
      [
        orgA,
        JSON.stringify(policy),
        JSON.stringify({
          ...fakeBudgets,
          defaultRunMicros: 1000000,
          orgPeriodMicros: 10000000,
        }),
      ],
    );
    await assert.rejects(
      chat(b, { ...request, operation: plan }),
      /run has insufficient spending headroom/,
    );
  }
  assert.equal(b.calls.length, 0);
});
test("Context admission identifies oversize requests before any spend reservation", async (t) => {
  const b = await setup(t);
  await assert.rejects(
    chat(b, {
      ...request,
      messages: [{ role: "user", content: "x".repeat(20000) }],
    }),
    /model context limit/,
  );
  assert.equal(b.calls.length, 0);
  assert.equal(
    (await b.db.query("select id from public.rt_spend_attempts")).length,
    0,
  );
});
const schema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
};
const ok = (m: string): Reply => ({
  model: m,
  provider: "fixture",
  executionId: "provider-id",
  finish: "stop",
  text: '{"ok":true}',
  toolCalls: [],
  usage: { input: 80, output: 20, cacheRead: 12, cacheWrite: 4, reasoning: 9 },
  reportedMicros: 3,
});
async function setup(
  t: TestContext,
  change?: (p: Config) => void,
  orgCap = 10000,
) {
  const db = await harness(t);
  const p = structuredClone(fakePolicy);
  for (const m of [...p.tiers.haiku, ...p.tiers.sonnet]) m.ceiling.request = 10;
  change?.(p);
  await db.query(
    "insert into public.rt_routing_policy(org_id,version,policy,budgets) values($1,2,$2,$3)",
    [
      orgA,
      JSON.stringify(p),
      JSON.stringify({ ...fakeBudgets, orgPeriodMicros: orgCap }),
    ],
  );
  await createRun(db, orgA, "gateway", "task", { userId: userA });
  const lease = (await claim(db, orgA, "w"))!;
  await step(db, lease);
  const calls: Generation[] = [];
  const transport: Transport = {
    async generate(g) {
      calls.push(g);
      return ok(g.model.id);
    },
  };
  return { db, lease, node: "n", transport, calls };
}
async function step(db: Db, l: Lease) {
  await db.query(
    "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'n','llm','running')",
    [orgA, l.id],
  );
}
const ledger = (db: Db) =>
  db.query<{
    event_kind: string;
    tokens: number;
    reasoning_tokens: number;
    cached_tokens: number;
    cache_write_tokens: number;
    cost_provenance: string;
    credits: number;
    cost_micros: number;
    purchase_fee_micros: number;
  }>("select * from public.rt_usage_ledger order by created_at,id");

test("Routine requests route to Haiku; complex planning routes to Sonnet", () => {
  for (const purpose of [
    "conversation",
    "extract",
    "tools",
    "classify",
    "repair",
    "summarize",
  ] as const)
    assert.equal(tierFor({ ...request, purpose }, fakePolicy), "haiku");
  for (const purpose of ["planning", "compile", "ambiguous"] as const)
    assert.equal(tierFor({ ...request, purpose }, fakePolicy), "sonnet");
});
test("Escalation is bounded and preserves verified context; invalid structured output receives one repair", async (t) => {
  const b = await setup(t, (p) => {
    p.failuresForEscalation = 1;
  });
  const calls: Generation[] = [];
  b.transport.generate = async (g) => {
    calls.push(g);
    return { ...ok(g.model.id), text: "invalid" };
  };
  const invoke = () => chat(b, { ...request, schema });
  await assert.rejects(invoke, /invalid/);
  await assert.rejects(invoke, /invalid/);
  assert.deepEqual(
    calls.map((g) => g.model.id),
    ["cheap", "complex"],
  );
  assert.deepEqual(calls[1].messages[0], request.messages[0]);
  assert.equal(calls[1].messages[1].content, "invalid");
  assert.equal(
    (await ledger(b.db)).filter((r) => r.event_kind === "dispatch").length,
    2,
  );
});
test("Authentication, permission, connection and capacity failures do not trigger intelligence escalation", async (t) => {
  const b = await setup(t, (p) => {
    p.capacityRetries = 0;
  });
  for (const kind of [
    "auth",
    "permission",
    "connection",
    "capacity",
  ] as const) {
    b.transport.generate = async (g) => {
      assert.equal(g.model.id, "cheap");
      throw new ProviderFault(kind, kind !== "connection");
    };
    await assert.rejects(
      chat(b, { ...request, operation: kind }),
      ProviderFault,
    );
  }
  assert.equal(
    (await ledger(b.db)).filter((r) => r.event_kind === "dispatch").length,
    4,
  );
});
test("Retries and fallback attempts are separately metered; duplicate ledger events do not double-charge usage", async (t) => {
  const b = await setup(t, (p) => {
    p.tiers.haiku.push({ ...p.tiers.haiku[0], id: "backup" });
  });
  const models: string[] = [];
  b.transport.generate = async (g) => {
    models.push(g.model.id);
    if (models.length < 3) throw new ProviderFault("capacity", true);
    return ok(g.model.id);
  };
  const answer = await chat(b, request);
  assert.deepEqual(await chat(b, request), answer);
  assert.deepEqual(models, ["cheap", "cheap", "backup"]);
  const rows = await ledger(b.db);
  assert.equal(rows.length, 6);
  const [charged] = await b.db.query<{ total: number }>(
    "select sum(quantity)::int total from public.usage_ledger",
  );
  assert.equal(charged.total, 1);
});
test("Cached and reasoning tokens are accounted for without duplication; reported, estimated and unknown costs stay distinct", async (t) => {
  const b = await setup(t, (p) => {
    const rates = {
      input: 1000000,
      output: 2000000,
      cacheRead: 100000,
      cacheWrite: 2000000,
      request: 1,
    };
    for (const m of p.tiers.haiku) m.rates = m.ceiling = rates;
    p.purchaseFeeBps = 500;
  });
  for (const mode of ["reported", "estimated", "unknown"]) {
    b.transport.generate = async (g) => ({
      ...ok(g.model.id),
      reportedMicros: mode === "reported" ? 3 : null,
      usage: mode === "unknown" ? unknownUsage() : ok(g.model.id).usage,
    });
    const a = await chat(b, { ...request, operation: mode });
    assert.equal(a.costProvenance, mode);
    assert.equal(
      a.costMicros,
      mode === "reported" ? 3 : mode === "estimated" ? 115 : null,
    );
  }
  const rows = (await ledger(b.db)).filter(
    (v) => v.event_kind === "observation",
  );
  assert.equal(Number(rows[0].tokens), 100);
  assert.equal(Number(rows[0].cached_tokens), 12);
  assert.equal(Number(rows[0].cache_write_tokens), 4);
  assert.equal(Number(rows[0].reasoning_tokens), 9);
  assert.equal(Number(rows[1].purchase_fee_micros), 6);
  assert.equal(rows[2].tokens, null);
});
test("Concurrent reservations on distinct runs cannot spend the same organization budget", async (t) => {
  const b = await setup(t, undefined, 10);
  await b.db.query(
    "update public.organizations set concurrent_jobs=2 where id=$1",
    [orgA],
  );
  await createRun(b.db, orgA, "parallel", "task");
  const other = (await claim(b.db, orgA, "w2"))!;
  await step(b.db, other);
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  b.transport.generate = async (g) => {
    started.resolve();
    await release.promise;
    return ok(g.model.id);
  };
  const pending = chat(b, request);
  await started.promise;
  try {
    await assert.rejects(
      chat({ ...b, lease: other }, request),
      BudgetExhausted,
    );
  } finally {
    release.resolve();
  }
  await pending;
  assert.equal((await ledger(b.db)).length, 2);
});
test("Unknown provider outcomes retain reservations until idempotent reconciliation", async (t) => {
  const b = await setup(t, undefined, 10);
  b.transport.generate = async () => {
    throw new ProviderFault("interrupted");
  };
  await assert.rejects(chat(b, request), ProviderFault);
  await assert.rejects(
    chat(b, { ...request, operation: "next" }),
    BudgetExhausted,
  );
  const [row] = await b.db.query<{ id: string }>(
    "select id from public.rt_spend_attempts",
  );
  const o = {
    usage: ok("cheap").usage,
    cost: 0,
    fee: 0,
    provenance: "reported" as const,
    model: "cheap",
  };
  await reconcileBilling(b.db, orgA, row.id, o);
  await reconcileBilling(b.db, orgA, row.id, o);
  await assert.rejects(
    reconcileBilling(b.db, orgA, row.id, { ...o, cost: 2 }),
    /Conflicting/,
  );
  b.transport.generate = async (g) => ok(g.model.id);
  await chat(b, { ...request, operation: "next" });
  assert.equal(
    (await ledger(b.db)).filter((v) => v.event_kind === "reconciliation")
      .length,
    1,
  );
});
test("Crash after reserve, dispatch or settlement resumes without double dispatch", async (t) => {
  const b = await setup(t);
  for (const crashAt of [1, 2, 3]) {
    let commits = 0,
      calls = 0;
    const db: Db = {
      query: b.db.query,
      transaction: async (work) => {
        const value = await b.db.transaction(work);
        if (++commits === crashAt)
          throw new Error("Worker killed after commit");
        return value;
      },
    };
    const r = { ...request, operation: "crash" + crashAt };
    const transport: Transport = {
      generate: async (g) => {
        calls++;
        return ok(g.model.id);
      },
    };
    await assert.rejects(chat({ ...b, db, transport }, r), /Worker killed/);
    await b.db.query(
      "update public.rt_runs set lease_until=now()-interval '1 second' where id=$1",
      [b.lease.id],
    );
    const old = b.lease;
    b.lease = (await claim(b.db, orgA, "new" + crashAt))!;
    await assert.rejects(
      chat({ ...b, lease: old, transport }, { ...request, operation: "stale" }),
      /lease lost/,
    );
    if (crashAt === 2) {
      await assert.rejects(chat({ ...b, transport }, r), OutcomeUnknown);
      assert.equal(calls, 0);
    } else {
      await chat({ ...b, transport }, r);
      assert.equal(calls, 1);
    }
  }
});
test("Cancellation and timeout after dispatch retain billing holds; pre-cancel never dispatches", async (t) => {
  const b = await setup(t, (p) => {
    p.timeoutMs = 80;
  });
  await assert.rejects(chat({ ...b, signal: AbortSignal.abort() }, request));
  assert.equal((await ledger(b.db)).length, 0);
  for (const mode of ["cancel", "timeout"]) {
    const controller = new AbortController();
    b.transport.generate = async (g, signal) => {
      assert.equal(
        (
          await b.db.query(
            "select id from public.rt_usage_ledger where event_kind='dispatch'",
          )
        ).length,
        mode === "cancel" ? 1 : 2,
      );
      if (mode === "cancel") controller.abort();
      if (!signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      throw new ProviderFault(mode === "cancel" ? "cancelled" : "timeout");
    };
    const timer = setTimeout(() => {}, 1000);
    try {
      await assert.rejects(
        chat(
          { ...b, signal: controller.signal },
          { ...request, operation: mode },
        ),
        ProviderFault,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  assert.equal(
    (
      await b.db.query(
        "select id from public.rt_spend_attempts where actual_micros is null",
      )
    ).length,
    2,
  );
});
test("Margin includes free consumption, actual fees and unpriced outcomes", async (t) => {
  const b = await setup(t);
  await chat(b, request);
  const finance = {
    start: "2000-01-01",
    end: "2100-01-01",
    closedAndReconciled: true,
    financials: [
      {
        plan: "starter",
        revenueMicros: 100,
        paymentFeesMicros: 2,
        infraMicros: 3,
        otherOperatingMicros: 1,
        purchaseFeesMicros: 1,
      },
      {
        plan: "free",
        revenueMicros: 0,
        paymentFeesMicros: 0,
        infraMicros: 3,
        otherOperatingMicros: 0,
        purchaseFeesMicros: 0,
      },
    ],
  };
  await b.db.query(
    "update public.organizations set plan_id=\'free\' where id=$1",
    [orgA],
  );
  await chat(b, { ...request, operation: "free-consumption" });
  await b.db.query(
    "update public.organizations set plan_id=\'starter\' where id=$1",
    [orgA],
  );
  const m = await margin(b.db, finance);
  assert.equal(
    m.plans.find((x) => x.plan === "starter")?.contributionMicros,
    90,
  );
  assert.equal(m.plans[0].model, 3);
  assert.equal(m.plans[0].contributionMicros, -6);
  assert.equal(m.plans[0].targetMet, null);
  b.transport.generate = async () => {
    throw new ProviderFault("timeout");
  };
  await assert.rejects(chat(b, { ...request, operation: "other" }));
  assert.equal(
    (await margin(b.db, finance)).plans.find((x) => x.plan === "starter")
      ?.targetMet,
    null,
  );
});
test("Crash after provider success before settlement retains the hold and fences the old worker", async (t) => {
  const b = await setup(t, undefined, 10);
  let sends = 0;
  b.transport.generate = async (g) => {
    sends++;
    await b.db.query(
      "update public.rt_runs set lease_until=now()-interval '1 second' where id=$1",
      [b.lease.id],
    );
    return ok(g.model.id);
  };
  await assert.rejects(chat(b, request), /lease lost/);
  b.lease = (await claim(b.db, orgA, "replacement"))!;
  await assert.rejects(chat(b, request), OutcomeUnknown);
  await assert.rejects(
    chat(b, { ...request, operation: "different" }),
    BudgetExhausted,
  );
  assert.equal(sends, 1);
  assert.equal((await ledger(b.db)).length, 1);
  const [hold] = await b.db.query(
    "select actual,settled_at from public.usage_reservations",
  );
  assert.deepEqual(hold, { actual: null, settled_at: null });
});
test("Terminal cancellation releases a crashed pre-dispatch reservation", async (t) => {
  const b = await setup(t);
  const interrupted: Db = {
    query: b.db.query,
    transaction: async (work) => {
      await b.db.transaction(work);
      throw new Error("crash");
    },
  };
  await assert.rejects(chat({ ...b, db: interrupted }, request), /crash/);
  await b.db.query(
    "update public.rt_runs set status='cancelled',lease_until=null,lease_owner=null where id=$1",
    [b.lease.id],
  );
  const [a] = await b.db.query(
    "select a.state,r.actual::int actual from public.rt_spend_attempts a join public.usage_reservations r on r.idempotency_key='runtime/'||a.id",
  );
  assert.deepEqual(a, { state: "released", actual: 0 });
  assert.equal((await ledger(b.db)).length, 0);
});
test("Degradation retains required context, schema and tools while removing optional work", async (t) => {
  const b = await setup(
    t,
    (p) => {
      p.tiers.sonnet[0].ceiling.request = 20000;
      p.tiers.haiku[0].ceiling.input = 1000000;
    },
    2000,
  );
  const r: ChatInput = {
    ...request,
    purpose: "planning",
    schema,
    tools: [
      { name: "required", description: "", schema: {} },
      {
        name: "optional",
        optional: true,
        description: "x".repeat(3000),
        schema: {},
      },
    ],
    optionalContext: [{ role: "user", content: "x".repeat(3000) }],
  };
  await assert.rejects(chat(b, { ...r, optional: true }), BudgetExhausted);
  assert.equal(b.calls.length, 0);
  await chat(b, r);
  assert.equal(b.calls.length, 1);
  const g = b.calls[0];
  assert.equal(g.model.id, "cheap");
  assert.deepEqual(g.messages, r.messages);
  assert.deepEqual(g.schema, r.schema);
  assert.deepEqual(
    g.tools.map((t) => t.name),
    ["required"],
  );
});
test("Integration attempts retain unknown costs and use configured unit rates or provider evidence", async (t) => {
  const { executeEffect } = await import("../../src/lib/runtime/effects");
  const b = await setup(t, (p) => {
    p.integrationRates = { '["kit","priced","1"]': 4 };
  });
  for (const tool of ["priced", "reported", "unknown"]) {
    const evidence =
      tool === "reported"
        ? { summary: true, costMicros: 2, providerRef: "reference" }
        : { summary: true };
    const perform = () =>
      executeEffect(
        b.db,
        b.lease,
        {
          toolkit: "kit",
          tool,
          version: "1",
          node: "n",
          mode: "read",
          args: {},
          itemKey: tool,
        },
        { execute: async () => evidence },
      );
    await perform();
    await perform();
  }
  const rows = (await ledger(b.db)).filter(
    (r) => r.event_kind === "observation",
  );
  assert.deepEqual(
    rows.map((r) => r.cost_provenance),
    ["estimated", "reported", "unknown"],
  );
  assert.deepEqual(
    rows.map((r) => (r.cost_micros === null ? null : Number(r.cost_micros))),
    [4, 2, null],
  );
  const [charge] = await b.db.query(
    "select sum(quantity)::int charged from public.usage_ledger",
  );
  assert.equal(charge.charged, 3);
});
test("An unpriced capacity failure holds its budget before any same-tier fallback", async (t) => {
  const b = await setup(
    t,
    (p) => {
      p.capacityRetries = 0;
      p.tiers.haiku.push({ ...p.tiers.haiku[0], id: "backup" });
    },
    10,
  );
  let sends = 0;
  b.transport.generate = async () => {
    sends++;
    throw new ProviderFault("capacity");
  };
  await assert.rejects(chat(b, request), BudgetExhausted);
  assert.equal(sends, 1);
  const [hold] = await b.db.query(
    "select actual_micros,upper_micros::int as held from public.rt_spend_attempts",
  );
  assert.deepEqual(hold, { actual_micros: null, held: 10 });
});
test("Emergency stop after reservation prevents dispatch and releases unused work credits", async (t) => {
  const b = await setup(t);
  let reserved = false;
  const db: Db = {
    query: b.db.query,
    transaction: async (work) => {
      const result = await b.db.transaction(work);
      if (!reserved) {
        reserved = true;
        await b.db.query(
          "insert into public.rt_rollout(org_id,halted) values($1,true)",
          [orgA],
        );
      }
      return result;
    },
  };
  await assert.rejects(chat({ ...b, db }, request));
  assert.equal(b.calls.length, 0);
  const [hold] = await b.db.query(
    "select a.state,r.actual::int actual from public.rt_spend_attempts a join public.usage_reservations r on r.idempotency_key='runtime/'||a.id",
  );
  assert.deepEqual(hold, { state: "released", actual: 0 });
  assert.equal((await ledger(b.db)).length, 0);
});
