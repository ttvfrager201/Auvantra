import { runtimeLog } from "../telemetry";
import { setTimeout as delay } from "node:timers/promises";
import type { Db, Queries } from "../db";
import { LimitsSchema, type Limits } from "../plan";
import { hash } from "../effects";
import { resumeAfterReconnect, type Lease } from "../store";
import { workCreditPolicy } from "../../work-credit-policy";
import { deterministicIntent } from "../../intent-policy";
import { cleanText, type Owner } from "./context";
import type { ChatEvent } from "../../chat-generation";

export type Frame = ChatEvent | { type: "done"; model?: string };
export type Input = {
  agentId: string;
  conversationId: string;
  requestId: string;
  input: string;
};
export async function flag(db: Queries, org: string) {
  const [r] = await db.query<{
    enabled: boolean;
    limits: Limits;
    context_bytes: number;
  }>(
    "select enabled,limits,context_bytes from public.rt_chat_flags where org_id=$1",
    [org],
  );
  return r?.enabled
    ? { limits: LimitsSchema.parse(r.limits), contextBytes: r.context_bytes }
    : null;
}
export async function enqueue(db: Db, o: Owner, input: Input, stopped = false) {
  if (cleanText(input.input) !== input.input)
    throw new Error("Remove credentials before sending");
  return db.transaction(async (tx) => {
    const config = await flag(tx, o.org);
    if (!config) throw new Error("Runtime chat disabled");
    await tx.query(
      `insert into public.chat_conversations(id,organization_id,user_id,agent_id,title)
      select $3,$1,$2,$4,$5 where public.rt_subject($1)=$2 on conflict(id) do nothing`,
      [o.org, o.user, o.conversation, o.agent, input.input.slice(0, 100)],
    );
    const [c] = await tx.query(
      "select id from public.chat_conversations where organization_id=$1 and id=$2 and user_id=$3 and agent_id=$4 and user_id=public.rt_subject($1) for update",
      [o.org, o.conversation, o.user, o.agent],
    );
    if (!c) throw new Error("Conversation unavailable");
    const key = hash(["chat", o.user, o.conversation, input.requestId]);
    const [prior] = await tx.query<{ id: string; objective: string }>(
      "select id,objective from public.rt_runs where org_id=$1 and request_key=$2 and user_id=$3",
      [o.org, key, o.user],
    );
    if (prior) {
      if (prior.objective !== input.input)
        throw new Error("Request identity changed");
      return prior.id;
    }
    const busy = await tx.query(
      "select id from public.rt_runs where org_id=$1 and conversation_id=$2 and status in ('queued','running')",
      [o.org, o.conversation],
    );
    if (busy.length) throw new Error("Conversation already running");
    const [r] = await tx.query<{ id: string }>(
      `insert into public.rt_runs(org_id,user_id,conversation_id,agent_id,request_key,objective,kind,budget,private_chat)
      values($1,$2,$3,$4,$5,$6,'interactive',$7,true) returning id`,
      [
        o.org,
        o.user,
        o.conversation,
        o.agent,
        key,
        input.input,
        JSON.stringify(config.limits),
      ],
    );
    await tx.query(
      "insert into public.rt_chat_turns(id,org_id,user_id,conversation_id,request_id) values($1,$2,$3,$4,$5)",
      [r.id, o.org, o.user, o.conversation, input.requestId],
    );
    const policy = workCreditPolicy();
    if (!stopped)
      await tx.query("select public.rt_chat_allowance($1,$2,$3,$4)", [
        o.org,
        r.id,
        policy.id,
        JSON.stringify(policy.definition),
      ]);
    await tx.query(
      "insert into public.chat_messages(conversation_id,request_id,role,content) values($1,$2,'user',$3)",
      [o.conversation, input.requestId, input.input],
    );
    await tx.query(
      "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'__alex','controller','succeeded')",
      [o.org, r.id],
    );
    await tx.query(
      "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat',$3)",
      [
        o.org,
        r.id,
        JSON.stringify({ type: "activity", text: "Preparing your response" }),
      ],
    );
    if (stopped) {
      await tx.query(
        "update public.rt_runs set status='cancelled' where org_id=$1 and id=$2",
        [o.org, r.id],
      );
      return r.id;
    }
    const denied = deterministicIntent(input.input);
    if (denied) {
      await tx.query(
        "update public.rt_chat_turns set answer=$3 where org_id=$1 and id=$2",
        [o.org, r.id, denied.message],
      );
      await tx.query(
        "update public.rt_runs set status='blocked' where org_id=$1 and id=$2",
        [o.org, r.id],
      );
    }
    return r.id;
  });
}
export async function claimTurn(
  db: Db,
  org: string,
  id: string,
  worker: string,
) {
  const claimStart = performance.now();
  const [lease] = await db.query<Lease>(
    "select * from public.rt_claim_run($1,$2,$3)",
    [org, worker, id],
  );
  if (lease) {
    await db.transaction(async (tx) => {
      const { lockLease } = await import("../store");
      await lockLease(tx, lease);
      await tx.query(
        "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat',$3)",
        [
          org,
          id,
          JSON.stringify({ type: "activity", text: "Alex is responding" }),
        ],
      );
      await tx.query(
        `insert into public.rt_events(org_id,run_id,type,data) select $1,$2,'timing',$3 where (select count(*) from public.rt_events where org_id=$1 and run_id=$2 and type='timing')<256`,
        [
          org,
          id,
          JSON.stringify({
            stage: "claim",
            ms: performance.now() - claimStart,
            ok: true,
          }),
        ],
      );
      await tx.query(
        `insert into public.rt_events(org_id,run_id,type,data) select $1,$2,'timing',jsonb_build_object('stage','job_pickup','ms',greatest(0,extract(epoch from clock_timestamp()-created_at)*1000),'ok',true) from public.rt_runs where org_id=$1 and id=$2 and (select count(*) from public.rt_events where org_id=$1 and run_id=$2 and type='timing')<256`,
        [org, id],
      );
    });
  }
  return lease;
}
export async function turnId(db: Queries, o: Owner, request: string) {
  const [t] = await db.query<{ id: string }>(
    `select t.id from public.rt_chat_turns t join public.rt_runs r on (r.org_id,r.id)=(t.org_id,t.id)
    where t.org_id=$1 and t.user_id=$2 and t.conversation_id=$3 and t.request_id=$4 and r.agent_id=$5 and t.user_id=public.rt_subject($1)`,
    [o.org, o.user, o.conversation, request, o.agent],
  );
  return t?.id;
}
export async function reconnect(
  db: Db,
  o: Owner,
  id: string,
  activeAccounts: ReadonlySet<string>,
) {
  const rows = await db.query<{ id: string; account_id: string }>(
    `select e.id,e.account_id from public.rt_effects e join public.rt_chat_turns t on (t.org_id,t.id)=(e.org_id,e.run_id)
    where e.org_id=$1 and t.id=$2 and t.user_id=$3 and t.user_id=public.rt_subject($1) and t.conversation_id=$4 and e.status='failed' and e.error_class='auth_expired'`,
    [o.org, id, o.user, o.conversation],
  );
  const rejected = rows.find((e) => activeAccounts.has(e.account_id));
  return !!rejected && resumeAfterReconnect(db, o.org, id, rejected.id);
}
export async function cancel(db: Db, o: Owner, request: string) {
  return db.transaction(async (tx) => {
    const id = await turnId(tx, o, request);
    if (!id) return false;
    const rows = await tx.query(
      "select id from public.rt_runs where org_id=$1 and id=$2 and status in ('queued','running','blocked','waiting_reconnection') for update",
      [o.org, id],
    );
    if (rows.length) {
      await tx.query("select public.rt_recover_dispatches($1,$2)", [o.org, id]);
      await tx.query(
        "update public.rt_runs set status='cancelled',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
        [o.org, id],
      );
    }
    return true;
  });
}
export async function frames(db: Queries, o: Owner, id: string, after: string) {
  if (
    !after.length ||
    after.length > 19 ||
    [...after].some((c) => c < "0" || c > "9") ||
    BigInt(after) > 9223372036854775807n
  )
    throw new Error("Invalid stream cursor");
  return db.query<{ id: string; data: Frame }>(
    `select e.id::text,e.data from public.rt_events e join public.rt_chat_turns t on (t.org_id,t.id)=(e.org_id,e.run_id)
    where e.org_id=$1 and t.user_id=$2 and t.user_id=public.rt_subject($1) and t.conversation_id=$3 and t.id=$4 and e.id>$5::bigint and e.type='chat' order by e.id limit 64`,
    [o.org, o.user, o.conversation, id, after],
  );
}
export function stream(
  db: Db,
  o: Owner,
  id: string,
  after: string,
  request: Request,
  handoff?: { requestId: string; afterMs: number },
) {
  const controller = new AbortController(),
    signal = AbortSignal.any([request.signal, controller.signal]),
    encoder = new TextEncoder();
  const sse = request.headers.get("accept")?.includes("text/event-stream");
  const handoffAt =
    handoff && !sse && request.headers.get("prefer") === "respond-async"
      ? Date.now() + handoff.afterMs
      : Infinity;
  const streamStart = performance.now();
  let firstDelta = false;
  let cursor = after;
  let observed = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(out) {
        try {
          while (!signal.aborted) {
            const batch = await frames(db, o, id, cursor);
            if (batch.length) {
              for (const row of batch) {
                cursor = row.id;
                if (!firstDelta && row.data.type === "delta" && row.data.text) {
                  firstDelta = true;
                  runtimeLog({
                    event: "stream_first_delta",
                    org: o.org,
                    run: id,
                    channel: "http",
                    ok: true,
                    ms: performance.now() - streamStart,
                  });
                }
                const data = JSON.stringify(row.data);
                out.enqueue(
                  encoder.encode(
                    sse
                      ? "id: " + cursor + "\ndata: " + data + "\n\n"
                      : data + "\n",
                  ),
                );
                if (!observed) {
                  observed = true;
                  await db.query(
                    "update public.rt_runs set first_stream_at=clock_timestamp() where org_id=$1 and id=$2 and user_id=$3 and first_stream_at is null",
                    [o.org, id, o.user],
                  );
                }
                if (row.data.type === "done") {
                  out.close();
                  return;
                }
              }
              return;
            }
            const [r] = await db.query<{ status: string }>(
              "select status from public.rt_runs where org_id=$1 and id=$2 and user_id=$3 and conversation_id=$4",
              [o.org, id, o.user, o.conversation],
            );
            if (!r || !["running", "queued"].includes(r.status)) {
              if ((await frames(db, o, id, cursor)).length) continue;
              break;
            }
            if (handoff && Date.now() >= handoffAt) {
              // These frames close this HTTP response. The leased run continues
              // and publishes its own final answer or approval to chat history.
              out.enqueue(
                encoder.encode(
                  JSON.stringify({
                    type: "continuation",
                    requestId: handoff.requestId,
                  }) + '\n{"type":"done"}\n',
                ),
              );
              break;
            }
            await delay(250, undefined, { signal });
          }
          out.close();
        } catch (e) {
          if (!signal.aborted) out.error(e);
          else
            try {
              out.close();
            } catch {}
        }
      },
      cancel() {
        controller.abort();
      },
    }),
    {
      headers: {
        "Content-Type": sse ? "text/event-stream" : "application/x-ndjson",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
        "X-Runtime-Run": id,
      },
    },
  );
}
