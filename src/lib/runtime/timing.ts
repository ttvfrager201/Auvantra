import { runtimeLog } from "./telemetry";
import { performance } from "node:perf_hooks";
import type { Db, Queries } from "./db";
import { lockLease, type Lease } from "./store";

export type Stage =
  | "job_pickup"
  | "claim"
  | "services_setup"
  | "membership_entitlement"
  | "context"
  | "capabilities"
  | "tool_retrieval"
  | "admission"
  | "model"
  | "tool"
  | "persistence";
type Sample = { stage: Stage; ms: number; ok: boolean; at: string };
const pending = new WeakMap<Db, Map<string, Sample[]>>();
const traceKey = (l: Lease) =>
  JSON.stringify([l.org_id, l.id, l.lease_owner, l.attempt]);
// Called only inside an already fenced transaction. Telemetry never checks out
// its own connection on the response path or contends with heartbeat renewal.
export async function flushTimings(tx: Queries, db: Db, l: Lease) {
  const traces = pending.get(db),
    key = traceKey(l),
    samples = traces?.get(key);
  if (!samples?.length) return;
  await tx.query(
    `insert into public.rt_events(org_id,run_id,type,data)
    select $1,$2,'timing',value from jsonb_array_elements($3::jsonb) value
    limit greatest(0,256-(select count(*) from public.rt_events where org_id=$1 and run_id=$2 and type='timing'))`,
    [l.org_id, l.id, JSON.stringify(samples)],
  );
  traces!.delete(key);
}
// Fixed metadata only: never record arguments, prompts, outputs or tokens.
export async function timing(
  db: Db,
  lease: Lease,
  stage: Stage,
  ms: number,
  ok = true,
) {
  await db.transaction(async (tx) => {
    await lockLease(tx, lease);
    await tx.query(
      `insert into public.rt_events(org_id,run_id,type,data)
      select $1,$2,'timing',$3 where (select count(*) from public.rt_events where org_id=$1 and run_id=$2 and type='timing')<256`,
      [
        lease.org_id,
        lease.id,
        JSON.stringify({
          stage,
          ms: Math.round(Math.min(86400000, Math.max(0, ms)) * 100) / 100,
          ok,
        }),
      ],
    );
  });
}
export async function span<T>(
  db: Db,
  lease: Lease,
  stage: Stage,
  work: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  let ok = false;
  try {
    const value = await work();
    ok = true;
    return value;
  } finally {
    const sample = {
      stage,
      ms: Math.round((performance.now() - start) * 100) / 100,
      ok,
      at: new Date().toISOString(),
    };
    runtimeLog({
      event: "stage",
      org: lease.org_id,
      run: lease.id,
      attempt: lease.attempt,
      stage,
      ms: sample.ms,
      ok,
    });
    const traces = pending.get(db) ?? new Map<string, Sample[]>();
    pending.set(db, traces);
    if (traces.size >= 128 && !traces.has(traceKey(lease)))
      traces.delete(traces.keys().next().value!);
    const samples = traces.get(traceKey(lease)) ?? [];
    if (samples.length < 256) samples.push(sample);
    traces.set(traceKey(lease), samples);
  }
}
