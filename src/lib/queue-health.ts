import type { DatabaseSync } from "node:sqlite";
export class QueueHealth {
  constructor(private database: DatabaseSync) {
    database.exec(`CREATE TABLE IF NOT EXISTS worker_queue_health (
      queue TEXT PRIMARY KEY,started_at INTEGER NOT NULL DEFAULT 0,
      finished_at INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL)`);
  }
  started(queue: string) {
    this.database
      .prepare(
        `INSERT INTO worker_queue_health(queue,started_at,state) VALUES(?,?,'running')
      ON CONFLICT(queue) DO UPDATE SET started_at=excluded.started_at,state='running'`,
      )
      .run(queue, Date.now());
  }
  finished(queue: string) {
    this.database
      .prepare(
        "UPDATE worker_queue_health SET finished_at=?,state='healthy',failures=0 WHERE queue=?",
      )
      .run(Date.now(), queue);
  }
  failed(queue: string) {
    this.database
      .prepare(
        "UPDATE worker_queue_health SET finished_at=?,state='error',failures=failures+1 WHERE queue=?",
      )
      .run(Date.now(), queue);
  }
  snapshot() {
    return this.database
      .prepare("SELECT * FROM worker_queue_health ORDER BY queue")
      .all();
  }
}
