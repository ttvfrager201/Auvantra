import { leaseGuard } from "../src/lib/runtime/lease-guard";
import {
  runtimeLog,
  errorCode,
  withRuntimeTrace,
} from "../src/lib/runtime/telemetry";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { workerDatabase } from "../src/lib/workflows/services";
import { memberDb } from "../src/lib/runtime/alex/http";
import { liveServices } from "../src/lib/runtime/alex/live";
import { claimTurn } from "../src/lib/runtime/alex/turns";
import { heartbeat, lockLease } from "../src/lib/runtime/store";
import {
  runTick,
  scheduleDue,
  resumeHeldEvent,
} from "../src/lib/runtime/automations/runs";
async function main() {
  if (
    (process.env.NODE_ENV === "production" ||
      process.env.RAILWAY_ENVIRONMENT_ID) &&
    !process.send
  )
    throw new Error("Start the worker through the shared-volume supervisor");
  const directory = workerDatabase(),
    worker = randomUUID();
  let stopped = false;
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      stopped = true;
    });
  while (!stopped) {
    const { data, error } = await directory.rpc("rt_automation_jobs");
    if (error) {
      runtimeLog({
        event: "automation_poll_failed",
        ok: false,
        code: errorCode(error),
      });
      await delay(2000);
      continue;
    }
    process.send?.("poll-ok");
    for (const j of data as {
      org_id: string;
      user_id: string;
      id: string;
      kind: string;
    }[]) {
      if (stopped) break;
      await withRuntimeTrace({ org: j.org_id, run: j.id, worker }, async () => {
        try {
          const db = memberDb(j.user_id);
          if (
            (
              await db.query(
                "select org_id from public.rt_rollout where org_id=$1 and halted",
                [j.org_id],
              )
            ).length
          )
            return;
          if (j.kind === "held-event") {
            await resumeHeldEvent(
              db,
              { org: j.org_id, user: j.user_id, agent: "" },
              j.id,
            );
            return;
          }
          if (j.kind === "schedule") {
            await scheduleDue(
              db,
              { org: j.org_id, user: j.user_id, agent: "" },
              j.id,
            );
            return;
          }
          const l = await claimTurn(db, j.org_id, j.id, worker);
          if (!l) return;
          const guard = leaseGuard(l, async () => {
            await heartbeat(memberDb(j.user_id, "control"), l);
            process.send?.("poll-ok");
          });
          try {
            const services = await liveServices(db, l, true);
            services.signal = guard.signal;
            while (
              !stopped &&
              !guard.signal.aborted &&
              (await runTick(db, l, services)) === "running"
            )
              await delay(25);
          } catch (error) {
            runtimeLog({
              event: "worker_turn_failed",
              org: l.org_id,
              run: l.id,
              attempt: l.attempt,
              ok: false,
              code: errorCode(error),
            });
            await db
              .transaction(async (tx) => {
                await lockLease(tx, l);
                await tx.query(
                  "update public.rt_runs set status='blocked',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
                  [l.org_id, l.id],
                );
              })
              .catch((error) =>
                runtimeLog({
                  event: "worker_recovery_failed",
                  org: l.org_id,
                  run: l.id,
                  attempt: l.attempt,
                  ok: false,
                  code: errorCode(error),
                }),
              );
          } finally {
            await guard.stop();
          }
        } catch (error) {
          runtimeLog({
            event: "automation_job_failed",
            org: j.org_id,
            run: j.id,
            ok: false,
            code: errorCode(error),
          });
        }
      });
    }
    await delay(500);
  }
}
main().catch((error) => {
  runtimeLog({
    event: "automation_worker_failed",
    ok: false,
    code: errorCode(error),
  });
  process.exitCode = 1;
});
