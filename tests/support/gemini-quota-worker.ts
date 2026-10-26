import { DatabaseSync } from "node:sqlite";
import { managedGeminiSettings } from "../../src/lib/gemini/config";
import { GeminiScheduler } from "../../src/lib/gemini/scheduler";
import { SqliteQuotaStore } from "../../src/lib/gemini/store";
async function main() {
  const database = new DatabaseSync(process.argv[2]);
  database.exec("PRAGMA busy_timeout=5000");
  const store = new SqliteQuotaStore(database),
    settings = managedGeminiSettings({
      GEMINI_API_KEY: "worker-fixture",
      GEMINI_SMOOTH_RPM: "false",
    });
  const scheduler = new GeminiScheduler(store, settings);
  let admitted = 0;
  for (let i = 0; i < 15; i++) {
    const id = `${process.pid}-${i}`;
    await scheduler.enqueue(id);
    const result = await scheduler.tryReserve(
      id,
      [
        {
          project: "workers",
          model: "gemini-3.5-flash-lite",
          key: "shared-key",
        },
      ],
      10,
    );
    if (result.ticket) {
      admitted++;
      await scheduler.finish(result.ticket, 5);
    } else
      await store.mutate((state) => {
        state.queue = state.queue.filter((item) => item.id !== id);
      });
  }
  database.close();
  process.stdout.write(JSON.stringify({ admitted }));
}
void main();
