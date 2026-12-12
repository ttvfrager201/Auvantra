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
          continue;
        if (j.kind === "held-event") {
          await resumeHeldEvent(
            db,
            { org: j.org_id, user: j.user_id, agent: "" },
            j.id,
          );
          continue;
        }
        if (j.kind === "schedule") {
          await scheduleDue(
            db,
            { org: j.org_id, user: j.user_id, agent: "" },
            j.id,
          );
          continue;
        }
        const l = await claimTurn(db, j.org_id, j.id, worker);
        if (!l) continue;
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
          const services = await liveServices(db, l, true);
          while (
            !stopped &&
            !lost &&
            (await runTick(db, l, services)) === "running"
          )
            await delay(25);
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
      } catch {
        console.error("Automation polling item deferred.");
      }
    }
    await delay(500);
  }
}
main().catch(() => {
  console.error("Automation worker stopped.");
  process.exitCode = 1;
});
