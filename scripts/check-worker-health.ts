import { DatabaseSync } from "node:sqlite";
import path from "node:path";
try {
  const database = new DatabaseSync(
    path.join(process.env.AGENTOS_DATA_DIR || ".data", "agentos.sqlite"),
    { readOnly: true },
  );
  const row = database
    .prepare("SELECT MAX(heartbeat_at) AS last FROM wf_worker_health")
    .get();
  const queues = database
    .prepare(
      "SELECT COUNT(*) AS n FROM worker_queue_health WHERE state='error' OR (state='running' AND started_at<?)",
    )
    .get(Date.now() - 180000);
  database.close();
  if (
    !row?.last ||
    Date.now() - Number(row.last) > 60000 ||
    Number(queues?.n) > 0
  )
    process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
