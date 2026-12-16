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
  let nextShadowCleanup = 0;
  while (!stopped) {
    if (Date.now() >= nextShadowCleanup) {
      const r = await scheduler.rpc("rt_reap_shadow");
      if (r.error) console.error("Shadow recovery deferred.");
      nextShadowCleanup = Date.now() + 30000;
    }
    const result = await scheduler.rpc("rt_chat_jobs");
    if (result.error) {
      await delay(2000);
      continue;
    }
    process.send?.("poll-ok");
    turns.submit(result.data, async (job) => {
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
      let lost = false;
      const timer = setInterval(
        () =>
          void heartbeat(db, l)
            .then(() => process.send?.("poll-ok"))
            .catch(() => {
              lost = true;
            }),
        10000,
      );
      try {
        const services = await span(db, l, "services_setup", () =>
          liveServices(db, l),
        );
        while (
          !lost &&
          !stopped &&
          (await interactiveTick(db, l, services)) === "running"
        )
          await delay(0);
      } catch {
        await db
          .transaction(async (tx) => {
            await lockLease(tx, l);
            await tx.query(
              "update public.rt_runs set status='blocked',lease_owner=null,lease_until=null where org_id=$1 and id=$2",
              [l.org_id, l.id],
            );
          })
          .catch(() => {});
      } finally {
        clearInterval(timer);
      }
    });
    if (!stopped) await delay(50);
  }
  await turns.drain();
}
main().catch(() => {
  console.error("Runtime chat worker stopped.");
  process.exitCode = 1;
});
