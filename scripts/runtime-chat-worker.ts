import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { workerDatabase } from "../src/lib/workflows/services";
import { memberDb } from "../src/lib/runtime/alex/http";
import { claimTurn } from "../src/lib/runtime/alex/turns";
import { interactiveTick } from "../src/lib/runtime/alex/agent";
import { liveServices } from "../src/lib/runtime/alex/live";
import { heartbeat, lockLease } from "../src/lib/runtime/store";
async function main() {
  const scheduler = workerDatabase(),
    worker = randomUUID();
  let stopped = false;
  process.on("SIGTERM", () => {
    stopped = true;
  });
  process.on("SIGINT", () => {
    stopped = true;
  });
  while (!stopped) {
    const result = await scheduler.rpc("rt_chat_jobs");
    if (result.error) {
      await delay(2000);
      continue;
    }
    for (const job of result.data as {
      org_id: string;
      user_id: string;
      id: string;
    }[]) {
      if (stopped) break;
      const db = memberDb(job.user_id),
        l = await claimTurn(db, job.org_id, job.id, worker);
      if (!l) continue;
      let lost = false;
      const timer = setInterval(
        () =>
          void heartbeat(db, l).catch(() => {
            lost = true;
          }),
        10000,
      );
      try {
        const services = await liveServices(db, l);
        while (
          !lost &&
          !stopped &&
          (await interactiveTick(db, l, services)) === "running"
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
    }
    if (!stopped) await delay(250);
  }
}
main().catch(() => {
  console.error("Runtime chat worker stopped.");
  process.exitCode = 1;
});
