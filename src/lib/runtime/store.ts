import type { Db, Queries } from "./db";

export type RunKind = "interactive" | "task" | "scheduled" | "event";
export type ReleaseStatus =
  | "queued"
  | "completed"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "waiting_reconnection";
export type StepStatus =
  "pending" | "running" | "succeeded" | "failed" | "blocked";
export interface Run {
  id: string;
  org_id: string;
  request_key: string;
  status: ReleaseStatus | "running";
  attempt: number;
  lease_owner: string | null;
  lease_until: Date | null;
}
export interface Lease extends Run {
  status: "running";
  lease_owner: string;
  lease_until: Date;
}

export async function createRun(
  db: Db,
  org: string,
  requestKey: string,
  kind: RunKind,
  details: {
    userId?: string;
    agentId?: string;
    objective?: string;
    conversationId?: string;
    workflowVersionId?: string;
    triggerId?: string;
  } = {},
): Promise<Run> {
  return db.transaction(async (tx) => {
    const [created] = await tx.query<Run>(
      `insert into public.rt_runs (org_id,request_key,kind,user_id,agent_id,objective,conversation_id,workflow_version_id,trigger_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (org_id,request_key) do nothing returning *`,
      [
        org,
        requestKey,
        kind,
        details.userId ?? null,
        details.agentId ?? null,
        details.objective ?? null,
        details.conversationId ?? null,
        details.workflowVersionId ?? null,
        details.triggerId ?? null,
      ],
    );
    if (created) return created;
    const [existing] = await tx.query<Run>(
      "select * from public.rt_runs where org_id=$1 and request_key=$2",
      [org, requestKey],
    );
    if (!existing) throw new Error("Existing run unavailable");
    return existing;
  });
}

export async function claim(
  db: Queries,
  org: string,
  worker: string,
): Promise<Lease | null> {
  const [run] = await db.query<Lease>(
    "select * from public.rt_claim_run($1,$2)",
    [org, worker],
  );
  return run ?? null;
}

export class LeaseLost extends Error {
  constructor() {
    super("Run lease lost");
    this.name = "LeaseLost";
  }
}

export async function lockLease(tx: Queries, lease: Lease) {
  const rows = await tx.query(
    `select id from public.rt_runs where org_id=$1 and id=$2 and lease_owner=$3 and attempt=$4
     and status='running' and lease_until > clock_timestamp() for update`,
    [lease.org_id, lease.id, lease.lease_owner, lease.attempt],
  );
  if (!rows.length) throw new LeaseLost();
}

export async function heartbeat(db: Db, lease: Lease) {
  return db.transaction(async (tx) => {
    // Serialize renewals with admission so a concurrent claim cannot count an
    // old expiry while a renewal is about to commit.
    await tx.query("select pg_advisory_xact_lock(hashtextextended($1,2811))", [
      lease.org_id,
    ]);
    await lockLease(tx, lease);
    await tx.query(
      `update public.rt_runs set heartbeat_at=clock_timestamp(), lease_until=clock_timestamp()+interval '45 seconds'
      where org_id=$1 and id=$2`,
      [lease.org_id, lease.id],
    );
  });
}

export async function release(db: Db, lease: Lease, status: ReleaseStatus) {
  await db.transaction(async (tx) => {
    await lockLease(tx, lease);
    const updated = await tx.query(
      `update public.rt_runs set status=$3,lease_owner=null,lease_until=null where org_id=$1 and id=$2
       and not exists (select 1 from public.rt_effects where org_id=$1 and run_id=$2 and status='dispatched')
       and ($3 <> 'completed' or not exists (select 1 from public.rt_effects where org_id=$1 and run_id=$2 and status <> 'succeeded'))
       and ($3 <> 'completed' or not exists (select 1 from public.rt_steps where org_id=$1 and run_id=$2 and status <> 'succeeded'))
       returning id`,
      [lease.org_id, lease.id, status],
    );
    if (!updated.length) throw new Error("Run has unresolved effects");
  });
}

// Called after the bound account reconnects. Only a definite authentication
// rejection is eligible for another attempt. Unknown writes keep their status.
export async function resumeAfterReconnect(
  db: Db,
  org: string,
  runId: string,
  effectId: string,
) {
  return db.transaction(async (tx) => {
    const [run] = await tx.query(
      "select id from public.rt_runs where org_id=$1 and id=$2 and status='waiting_reconnection' for update",
      [org, runId],
    );
    if (!run) return false;
    const [effect] = await tx.query(
      "select status from public.rt_effects where org_id=$1 and run_id=$2 and id=$3 and error_class='auth_expired'",
      [org, runId, effectId],
    );
    if (!effect) return false;
    await tx.query(
      "update public.rt_effects set status='planned',error_class=null where org_id=$1 and id=$2 and status='failed'",
      [org, effectId],
    );
    await tx.query(
      "update public.rt_runs set status='queued' where org_id=$1 and id=$2",
      [org, runId],
    );
    return true;
  });
}

export async function addStep(
  db: Db,
  lease: Lease,
  node: string,
  kind: string,
  dependsOn: string[] = [],
) {
  await db.transaction(async (tx) => {
    await lockLease(tx, lease);
    await tx.query(
      `insert into public.rt_steps(org_id,run_id,node_id,kind,depends_on)
      values ($1,$2,$3,$4,$5) on conflict (run_id,node_id) do nothing`,
      [lease.org_id, lease.id, node, kind, dependsOn],
    );
  });
}

const transitions: Record<StepStatus, StepStatus[]> = {
  pending: ["running", "blocked"],
  running: ["succeeded", "failed", "blocked"],
  succeeded: [],
  failed: [],
  blocked: ["pending"],
};

export async function transitionStep(
  db: Db,
  lease: Lease,
  node: string,
  from: StepStatus,
  to: StepStatus,
) {
  if (!transitions[from].includes(to))
    throw new Error("Invalid step transition");
  await db.transaction(async (tx) => {
    await lockLease(tx, lease);
    const changed = await tx.query(
      `update public.rt_steps s set status=$5,
        attempts=attempts + case when $5='running' then 1 else 0 end,
        started_at=case when $5='running' then clock_timestamp() else started_at end,
        finished_at=case when $5 in ('succeeded','failed') then clock_timestamp() end
      where org_id=$1 and run_id=$2 and node_id=$3 and status=$4
        and ($5 <> 'running' or not exists (select 1 from unnest(s.depends_on) as dep(node)
          where not exists (select 1 from public.rt_steps parent where parent.org_id=s.org_id
            and parent.run_id=s.run_id and parent.node_id=dep.node and parent.status='succeeded')))
        and ($5 <> 'succeeded' or not exists (select 1 from public.rt_effects e where
          e.org_id=s.org_id and e.run_id=s.run_id and e.node_id=s.node_id and e.status <> 'succeeded'))
      returning id`,
      [lease.org_id, lease.id, node, from, to],
    );
    if (!changed.length)
      throw new Error("Step state or dependencies prevent transition");
  });
}

export async function appendEvent(
  db: Db,
  lease: Lease,
  type: string,
  data: object,
) {
  return db.transaction(async (tx) => {
    await lockLease(tx, lease);
    const [event] = await tx.query<{ id: string }>(
      `insert into public.rt_events(org_id,run_id,type,data)
      values ($1,$2,$3,$4) returning id::text`,
      [lease.org_id, lease.id, type, JSON.stringify(data)],
    );
    return event.id;
  });
}

export async function reapExpired(db: Db, org: string) {
  return db.transaction(async (tx) => {
    const runs = await tx.query<{ id: string }>(
      `select id from public.rt_runs where org_id=$1
      and status='running' and lease_until <= clock_timestamp() order by id for update skip locked`,
      [org],
    );
    for (const run of runs) {
      await tx.query("select public.rt_recover_dispatches($1,$2)", [
        org,
        run.id,
      ]);
      await tx.query(
        "update public.rt_runs set status='queued',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
        [org, run.id],
      );
    }
    return runs.length;
  });
}

// Each query carries its own tenant predicate, including when the underlying
// connection has privileges to see more than one tenant.
export async function inspectRun(db: Queries, org: string, runId: string) {
  const params = [org, runId];
  const [run] = await db.query<Run>(
    "select * from public.rt_runs where org_id=$1 and id=$2",
    params,
  );
  const effects = await db.query(
    "select * from public.rt_effects where org_id=$1 and run_id=$2",
    params,
  );
  const receipts = await db.query(
    `select r.* from public.rt_receipts r join public.rt_effects e
    on (e.org_id,e.id)=(r.org_id,r.effect_id) where r.org_id=$1 and e.run_id=$2`,
    params,
  );
  const events = await db.query(
    "select * from public.rt_events where org_id=$1 and run_id=$2 order by id",
    params,
  );
  return { run: run ?? null, effects, receipts, events };
}
