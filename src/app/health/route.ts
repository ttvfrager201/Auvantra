import { statSync } from "node:fs";
import path from "node:path";
import { backendOrigin, runtimeRole } from "@/lib/deployment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    if (runtimeRole() === "frontend") {
      const result = await fetch(`${backendOrigin()}/health`, {
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      if (!result.ok) throw new Error("Backend unavailable");
      const data = await result.json();
      if (data.status !== "ok") throw new Error("Backend unavailable");
    } else {
      const { workflowStore, workerDatabase } =
        await import("@/lib/workflows/services");
      if (process.env.AUVANTRA_RUNTIME_WORKERS === "1") {
        for (const name of ["chat", "automation"]) {
          if (
            Date.now() -
              statSync(
                path.join(
                  process.env.AGENTOS_DATA_DIR!,
                  "runtime-" + name + ".heartbeat",
                ),
              ).mtimeMs >
            180000
          )
            throw new Error("Runtime worker unavailable");
        }
      }
      const store = workflowStore();
      if (!store.health().available) throw new Error("Worker unavailable");
      const queues = store.database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='worker_queue_health'",
        )
        .get();
      if (
        !queues ||
        Number(
          store.database
            .prepare(
              "SELECT COUNT(*) AS n FROM worker_queue_health WHERE state='error' OR (state='running' AND started_at<?)",
            )
            .get(Date.now() - 180000)?.n,
        ) > 0
      )
        throw new Error("Queue unavailable");
      const db = await workerDatabase()
        .from("billing_plan_catalog")
        .select("id")
        .limit(1)
        .abortSignal(AbortSignal.timeout(4000));
      if (db.error || !db.data?.length) throw new Error("Database unavailable");
    }
    return Response.json(
      { status: "ok" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { status: "unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
