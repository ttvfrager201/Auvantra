import { performance } from "node:perf_hooks";
import type { Db } from "./db";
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
    await timing(db, lease, stage, performance.now() - start, ok).catch(
      () => {},
    );
  }
}
