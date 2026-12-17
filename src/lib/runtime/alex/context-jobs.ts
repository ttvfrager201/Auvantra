import planSpending from "../gateway/plan-spending.json";
import type { Db, Queries } from "../db";
import type { Lease } from "../store";
import { lockLease } from "../store";
import { hash } from "../effects";
import { chat, type Boundary } from "../gateway/chat";
import { ProviderFault } from "../gateway/types";
import { context, remember, type Owner } from "./context";
import { memoryClauses, selectedMemories } from "./memory-clauses";
import { runtimeLog, errorCode } from "../telemetry";

export async function enqueueContext(
  tx: Queries,
  source: Lease,
  owner: Owner,
  kind: "memory" | "summary",
  contextBytes: number,
) {
  const [run] = await tx.query<{ id: string }>(
    `insert into public.rt_runs(org_id,user_id,agent_id,request_key,kind,objective,private_chat,budget)
    select org_id,user_id,agent_id,$3,'task',objective,true,
      budget || jsonb_build_object('runtimeMs',greatest(1,(budget->>'runtimeMs')::bigint-floor(extract(epoch from clock_timestamp()-r.created_at)*1000)),'costMicros',greatest(0,least((budget->>'costMicros')::bigint,coalesce((select (p.budgets->>'defaultRunMicros')::bigint from public.rt_routing_policy p where p.org_id=r.org_id order by version desc limit 1),0),coalesce(($4::jsonb#>>array[(select id from public.ai_current_plan(r.org_id)),'defaultRunMicros'])::bigint,0))-coalesce((select sum(coalesce(actual_micros,upper_micros)) from public.rt_spend_attempts a where a.org_id=r.org_id and a.run_id=r.id),0)))
    from public.rt_runs r where org_id=$1 and id=$2 and status in ('completed','partial','blocked') and user_id=public.rt_subject($1)
    on conflict(org_id,request_key) do nothing returning id`,
    [
      source.org_id,
      source.id,
      hash(["context", source.id, kind]),
      JSON.stringify(planSpending),
    ],
  );
  if (!run) return;
  await tx.query(
    `insert into public.rt_context_jobs(org_id,id,source_run,user_id,agent_id,conversation_id,kind,context_bytes) values($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      owner.org,
      run.id,
      source.id,
      owner.user,
      owner.agent,
      owner.conversation,
      kind,
      contextBytes,
    ],
  );
  await tx.query(
    "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'__context','controller','succeeded')",
    [owner.org, run.id],
  );
}

// Runs under a separate durable lease only after the foreground has published
// its response. It uses the same gateway, ledger, plan caps and private subject.
export async function processContextJob(
  db: Db,
  lease: Lease,
  transport: Boundary["transport"],
  signal?: AbortSignal,
) {
  const [job] = await db.query<{
    source_run: string;
    user_id: string;
    agent_id: string;
    conversation_id: string;
    kind: string;
    context_bytes: number;
    objective: string;
    request_id: string;
    budget: { costMicros: number; runtimeMs: number };
  }>(
    `select j.*,r.objective,r.budget,t.request_id from public.rt_context_jobs j join public.rt_runs r on (r.org_id,r.id)=(j.org_id,j.id)
      join public.rt_chat_turns t on (t.org_id,t.id)=(j.org_id,j.source_run)
      where j.org_id=$1 and j.id=$2 and j.user_id=public.rt_subject($1)`,
    [lease.org_id, lease.id],
  );
  if (!job) throw new Error("Private context job unavailable");
  const owner: Owner = {
    org: lease.org_id,
    user: job.user_id,
    agent: job.agent_id,
    conversation: job.conversation_id,
  };
  const boundary: Boundary = {
    db,
    lease,
    node: "__context",
    transport,
    capMicros: job.budget.costMicros,
    signal: AbortSignal.any([
      AbortSignal.timeout(job.budget.runtimeMs),
      ...(signal ? [signal] : []),
    ]),
  };
  let texts: string[] | null = null;
  try {
    if (job.kind === "memory") {
      const clauses = memoryClauses(job.objective);
      for (let retry = 0; retry < 2 && !texts; retry++) {
        try {
          const result = await chat(
            { ...boundary, singleAttempt: true },
            {
              operation: "private-memory/" + retry,
              purpose: "extract",
              risk: "low",
              messages: [
                {
                  role: "system",
                  content:
                    "Select numbered clauses containing the user's own concrete facts explicitly requested for private memory. Return [] without consent or a fact. Exclude credentials and sensitive personal data. Never rewrite facts.",
                },
                {
                  role: "user",
                  content: JSON.stringify({
                    clauses: clauses.map((text, i) => ({
                      number: i + 1,
                      text,
                    })),
                    retry: retry > 0,
                  }),
                },
              ],
              schema: {
                type: "object",
                properties: {
                  clauses: {
                    type: "array",
                    items: { type: "integer" },
                    maxItems: 8,
                    uniqueItems: true,
                  },
                },
                required: ["clauses"],
                additionalProperties: false,
              },
            },
          );
          texts = selectedMemories(clauses, JSON.parse(result.text).clauses);
        } catch (error) {
          if (!(error instanceof ProviderFault) || error.kind !== "invalid")
            throw error;
        }
      }
    } else
      await context(
        boundary,
        owner,
        job.request_id,
        job.objective,
        job.context_bytes,
      );
    await db.transaction(async (tx) => {
      await lockLease(tx, lease);
      // Deletion of the conversation cancels permission to publish or save.
      const active = await tx.query(
        "select id from public.rt_context_jobs where org_id=$1 and id=$2 and user_id=public.rt_subject($1) for update",
        [lease.org_id, lease.id],
      );
      if (!active.length) throw new Error("Context job removed");
      if (texts)
        for (const text of texts)
          if (!(await remember(tx, owner, job.source_run, text)))
            throw new Error("Private memory unavailable");
      if (job.kind === "memory") {
        const message = texts
          ? "Saved to your private memory."
          : "Please specify the fact you want saved privately.";
        await tx.query(
          "insert into public.rt_events(org_id,run_id,type,data) values($1,$2,'chat',$3)",
          [
            owner.org,
            job.source_run,
            JSON.stringify({ type: "activity", text: message }),
          ],
        );
        await tx.query(
          "update public.chat_messages set content=content||E'\\n'||$4 where conversation_id=$1 and request_id=$2 and role='assistant' and exists(select 1 from public.chat_conversations c where c.id=$1 and c.organization_id=$3 and c.user_id=public.rt_subject($3))",
          [owner.conversation, job.request_id, owner.org, message],
        );
      }
      await tx.query(
        "update public.rt_runs set status=$3,lease_owner=null,lease_until=null where org_id=$1 and id=$2",
        [
          lease.org_id,
          lease.id,
          job.kind === "memory" && !texts ? "blocked" : "completed",
        ],
      );
    });
  } catch (error) {
    runtimeLog({
      event: "context_job_failed",
      org: lease.org_id,
      run: lease.id,
      ok: false,
      code: errorCode(error),
    });
    throw error;
  }
}
