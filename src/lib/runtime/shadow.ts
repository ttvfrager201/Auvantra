import { randomUUID } from "node:crypto";
import type { Db } from "./db";
import { hash } from "./effects";
import { capabilities } from "./alex/router";
import { planTask } from "./alex/planner";
import { claimTurn } from "./alex/turns";
import { loadCatalog, actionOf, type Authority } from "./validator";
import { BudgetExhausted } from "./gateway/types";
import type { Transport } from "./gateway/policy";
import type { Lease } from "./store";
import { heartbeat, lockLease } from "./store";
import { cleanText } from "./alex/context";
import { decodeAssistantContent } from "../chat-apps";

export interface ShadowInput {
  org: string;
  user: string;
  agent: string;
  conversation: string;
  request: string;
  objective: string;
}
export async function shadowPlan(
  db: Db,
  i: ShadowInput,
  boundary: (
    l: Lease,
  ) => Promise<{ authority: Authority; transport: Transport }>,
) {
  if (cleanText(i.objective) !== i.objective) return;
  const prepared = await db.transaction(async (tx) => {
    const [f] = await tx.query<{ shadow_cap: string }>(
      "select shadow_cap from public.rt_rollout where org_id=$1 and shadow and not halted and shadow_cap>0 and public.rt_subject($1)=$2",
      [i.org, i.user],
    );
    if (!f) return;
    const key = hash(["shadow", i.user, i.conversation, i.request]);
    const [run] = await tx.query<{ id: string }>(
      "insert into public.rt_runs(org_id,user_id,agent_id,kind,private_chat,request_key,budget) values($1,$2,$3,'task',true,$4,$5) on conflict do nothing returning id",
      [
        i.org,
        i.user,
        i.agent,
        key,
        JSON.stringify({ costMicros: Number(f.shadow_cap) }),
      ],
    );
    if (!run) return;
    await tx.query(
      "insert into public.rt_evaluations(org_id,run_id,mode) values($1,$2,'shadow')",
      [i.org, run.id],
    );
    await tx.query(
      "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'planner','controller','succeeded')",
      [i.org, run.id],
    );
    return { id: run.id, cap: Number(f.shadow_cap) };
  });
  if (!prepared) return;
  const l = await claimTurn(db, i.org, prepared.id, randomUUID());
  if (!l) {
    await db.query(
      "update public.rt_runs set status='cancelled' where org_id=$1 and id=$2 and status='queued'",
      [i.org, prepared.id],
    );
    return;
  }
  const timer = setInterval(() => void heartbeat(db, l).catch(() => {}), 10000);
  timer.unref();
  let comparison = "unavailable",
    valid = false,
    estimate: number | null = null;
  let tools: string[] = [];
  try {
    const { authority, transport } = await boundary(l);
    if (authority.org !== i.org) throw Error("Authority mismatch");
    const catalog = await loadCatalog(db, i.org);
    const plan = await planTask(
      { db, lease: l, node: "planner", transport, capMicros: prepared.cap },
      i.objective,
      [],
      capabilities(catalog, authority),
      authority,
      null,
    );
    valid = true;
    tools = [
      ...new Set(
        plan.nodes.flatMap((n) => {
          const a = actionOf(n);
          return a ? [a.tool] : [];
        }),
      ),
    ].sort();
    estimate = 0;
    for (const n of plan.nodes) {
      const a = actionOf(n);
      const cost =
        a &&
        catalog.find(
          (c) =>
            c.tool === a.tool &&
            c.toolkit === a.toolkit &&
            c.version === a.version,
        )?.cost_micros;
      if (n.kind === "llm" || (a && !cost)) {
        estimate = null;
        break;
      }
      estimate +=
        Number(cost ?? 0) *
        n.retry.maxAttempts *
        (n.kind === "map"
          ? n.maxItems
          : n.kind === "paginate"
            ? n.maxPages
            : 1);
    }
    const [m] = await db.query<{ content: string }>(
      "select m.content from public.chat_messages m join public.chat_conversations c on c.id=m.conversation_id where c.organization_id=$1 and c.user_id=$2 and c.id=$3 and m.request_id=$4 and m.role='assistant'",
      [i.org, i.user, i.conversation, i.request],
    );
    const receipts = m ? decodeAssistantContent(m.content).receipts : undefined;
    comparison = receipts?.length
      ? hash(
          [
            ...new Set(receipts.filter((r) => r.successful).map((r) => r.tool)),
          ].sort(),
        ) === hash(tools)
        ? "match"
        : "different"
      : "validated";
  } catch (e) {
    comparison =
      e instanceof BudgetExhausted
        ? "budget"
        : e instanceof Error && e.message.startsWith("Plan validation")
          ? "invalid"
          : "unavailable";
  } finally {
    clearInterval(timer);
  }
  await db.transaction(async (tx) => {
    await lockLease(tx, l);
    await tx.query(
      "update public.rt_evaluations set valid=$3,capabilities=$4,estimated_micros=$5,comparison=$6 where org_id=$1 and run_id=$2",
      [i.org, l.id, valid, tools, estimate, comparison],
    );
    await tx.query(
      "update public.rt_runs set status=$3,lease_owner=null,lease_until=null where org_id=$1 and id=$2",
      [i.org, l.id, valid ? "completed" : "partial"],
    );
  });
}
