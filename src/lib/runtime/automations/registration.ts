import { registerTrigger } from "../ownership";
import { randomUUID } from "node:crypto";
import type { Db } from "../db";
import { hash } from "../effects";
import { claimTurn } from "../alex/turns";
import { lockLease, release } from "../store";
import { loadPolicy } from "../gateway/policy";
import { reserve, dispatchMark, observe } from "../gateway/accounting";
import { unknownUsage } from "../gateway/types";
import { settings, version, type Owner } from "./compiler";

export async function registerSource(
  db: Db,
  o: Owner,
  id: string,
  accountToolkit: string,
  provider: { toolkit(): Promise<string>; register(): Promise<string> },
) {
  const v = await version(db, o, id),
    limits = await settings(db, o.org);
  if (!limits || v.spec.trigger.kind !== "event")
    throw new Error("Event source unavailable");
  const trigger = v.spec.trigger;
  const identity = hash(["register", o.user, id, v.spec_hash]);
  const [run] = await db.query<{ id: string }>(
    "insert into public.rt_runs(org_id,user_id,agent_id,kind,private_chat,request_key,budget) select $1,$2,$3,'task',true,$4,$5 where public.rt_subject($1)=$2 on conflict(org_id,request_key) do update set request_key=excluded.request_key returning id",
    [o.org, o.user, v.agent_id, identity, JSON.stringify(limits)],
  );
  const l = await claimTurn(db, o.org, run.id, randomUUID());
  if (!l) {
    const [r] = await db.query<{ composio_trigger_id: string }>(
      "select composio_trigger_id from public.rt_triggers where org_id=$1 and workflow_version_id=$2 and composio_trigger_id not like 'pending:%'",
      [o.org, id],
    );
    if (r) return r.composio_trigger_id;
    throw new Error("Event registration requires reconciliation");
  }
  const policy = await loadPolicy(db, o.org),
    marker = "pending:" + run.id;
  async function attempt(
    operation: string,
    io: () => Promise<string>,
    write: boolean,
  ) {
    const a = await db.transaction(async (tx) => {
      await lockLease(tx, l!);
      const current = await version(tx, o, id, true);
      if (
        !(await settings(tx, o.org)) ||
        (current.pending_version ?? current.current_version) !== id ||
        (current.current_version === id && current.lifecycle === "active")
      )
        throw new Error("Review the current draft");
      if (write) {
        const rows = await tx.query(
          "update public.rt_triggers set composio_trigger_id=$3 where org_id=$1 and workflow_version_id=$2 and composio_trigger_id is null returning id",
          [o.org, id, marker],
        );
        if (!rows.length)
          throw new Error("Event registration requires reconciliation");
      }
      await tx.query(
        "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,$3,'call','running') on conflict do nothing",
        [o.org, l!.id, operation],
      );
      const a = await reserve(
        tx,
        l!,
        { node: operation, operation, ordinal: 1, digest: identity },
        policy,
        {
          kind: "tool",
          tokens: 0,
          upper: policy.budgets.unpricedToolBoundMicros,
          endpoint: "composio",
          write,
          cap: limits!.costMicros,
        },
      );
      if (!(await dispatchMark(tx, a)))
        throw new Error("Attempt already dispatched");
      return a;
    });
    const value = await io();
    if (!value || value.startsWith("pending:"))
      throw new Error("Invalid provider response");
    await db.transaction(async (tx) => {
      await lockLease(tx, l!);
      await observe(tx, a, {
        usage: unknownUsage(),
        cost: null,
        fee: null,
        provenance: "unknown",
        executionId: write ? value : null,
      });
      if (write) {
        const rows = await tx.query(
          "update public.rt_triggers set composio_trigger_id=$4 where org_id=$1 and workflow_version_id=$2 and composio_trigger_id=$3 returning id",
          [o.org, id, marker, value],
        );
        if (!rows.length) throw new Error("Registration needs reconciliation");
      }
      await tx.query(
        "update public.rt_steps set status='succeeded' where org_id=$1 and run_id=$2 and node_id=$3",
        [o.org, l!.id, operation],
      );
    });
    return value;
  }
  try {
    if (
      (await attempt("trigger-type", provider.toolkit, false)) !==
      accountToolkit
    )
      throw new Error("Event account mismatch");
    const result = await attempt(
      "trigger-register",
      () =>
        registerTrigger(
          db,
          o.org,
          "runtime",
          trigger.account,
          trigger.eventType,
          () => provider.register(),
          (id) => !!id,
          l,
        ),
      true,
    );
    await release(db, l, "completed");
    return result;
  } catch (error) {
    await release(db, l, "blocked").catch(() => {});
    throw error;
  }
}
