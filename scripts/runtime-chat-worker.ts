import { processContextJob } from "../src/lib/runtime/alex/context-jobs";
import { leaseGuard } from "../src/lib/runtime/lease-guard";
import {
  runtimeLog,
  errorCode,
  withRuntimeTrace,
} from "../src/lib/runtime/telemetry";
import { TurnPool } from "../src/lib/runtime/alex/worker-pool";
import { span } from "../src/lib/runtime/timing";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { workerDatabase } from "../src/lib/workflows/services";
import { memberDb } from "../src/lib/runtime/alex/http";
import { claimTurn } from "../src/lib/runtime/alex/turns";
import { interactiveTick } from "../src/lib/runtime/alex/agent";
import { liveServices } from "../src/lib/runtime/alex/live";
import { heartbeat, lockLease } from "../src/lib/runtime/store";
async function main() {
  if (
    (process.env.NODE_ENV === "production" ||
      process.env.RAILWAY_ENVIRONMENT_ID) &&
    !process.send
  )
    throw new Error("Start the worker through the shared-volume supervisor");
  const scheduler = workerDatabase(),
    worker = randomUUID();
  let stopped = false;
  process.on("SIGTERM", () => {
    stopped = true;
  });
  process.on("SIGINT", () => {
    stopped = true;
  });
  const turns = new TurnPool(4);
  const maintenance = new TurnPool(2);
  let nextMaintenancePoll = 0;
  let nextShadowCleanup = 0;
  while (!stopped) {
    if (Date.now() >= nextShadowCleanup) {
      const r = await scheduler.rpc("rt_reap_shadow");
      if (r.error)
        runtimeLog({
          event: "shadow_recovery_failed",
          ok: false,
          code: errorCode(r.error),
        });
      nextShadowCleanup = Date.now() + 30000;
    }
    const result = await scheduler.rpc("rt_chat_jobs");
    if (result.error) {
      runtimeLog({
        event: "chat_poll_failed",
        ok: false,
        code: errorCode(result.error),
      });
      await delay(2000);
      continue;
    }
    process.send?.("poll-ok");
    turns.submit(result.data, (job) =>
      withRuntimeTrace({ org: job.org_id, run: job.id, worker }, async () => {
        if (stopped) return;
        const db = memberDb(job.user_id);
        if (
          (
            await db.query(
              "select org_id from public.rt_rollout where org_id=$1 and halted",
              [job.org_id],
            )
          ).length
        )
          return;
        const l = await claimTurn(db, job.org_id, job.id, worker);
        if (!l) return;
        const guard = leaseGuard(l, async () => {
          await heartbeat(memberDb(job.user_id, "control"), l);
          process.send?.("poll-ok");
        });
        try {
          const services = await span(db, l, "services_setup", () =>
            liveServices(db, l),
          );
          services.signal = guard.signal;
          while (
            !guard.signal.aborted &&
            !stopped &&
            (await interactiveTick(db, l, services)) === "running"
          )
            await delay(0);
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
      }),
    );
    if (
      !stopped &&
      turns.size < turns.limit &&
      Date.now() >= nextMaintenancePoll
    ) {
      nextMaintenancePoll = Date.now() + 1000;
      const pending = await scheduler.rpc("rt_context_jobs_pending");
      if (pending.error)
        runtimeLog({
          event: "context_poll_failed",
          ok: false,
          code: errorCode(pending.error),
        });
      else
        maintenance.submit(pending.data, (job) =>
          withRuntimeTrace(
            { org: job.org_id, run: job.id, worker },
            async () => {
              const db = memberDb(job.user_id);
              const [lease] = await db.query<
                import("../src/lib/runtime/store").Lease
              >("select * from public.rt_claim_run($1,$2,$3)", [
                job.org_id,
                worker,
                job.id,
              ]);
              if (!lease) return;
              const guard = leaseGuard(lease, () =>
                heartbeat(memberDb(job.user_id, "control"), lease),
              );
              try {
                const services = await liveServices(db, lease);
                await processContextJob(
                  db,
                  lease,
                  services.gateway!,
                  guard.signal,
                );
              } catch (error) {
                runtimeLog({
                  event: "context_worker_failed",
                  org: lease.org_id,
                  run: lease.id,
                  ok: false,
                  code: errorCode(error),
                });
                await db
                  .transaction(async (tx) => {
                    await lockLease(tx, lease);
                    await tx.query(
                      "update public.rt_runs set status='blocked',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
                      [lease.org_id, lease.id],
                    );
                  })
                  .catch((error) =>
                    runtimeLog({
                      event: "context_recovery_failed",
                      org: lease.org_id,
                      run: lease.id,
                      ok: false,
                      code: errorCode(error),
                    }),
                  );
              } finally {
                await guard.stop();
              }
            },
          ),
        );
    }
    if (!stopped) await delay(50);
  }
  await Promise.all([turns.drain(), maintenance.drain()]);
}
main().catch((error) => {
  runtimeLog({
    event: "chat_worker_failed",
    ok: false,
    code: errorCode(error),
  });
  process.exitCode = 1;
});
