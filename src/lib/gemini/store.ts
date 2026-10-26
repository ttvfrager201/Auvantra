import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { AppError } from "../security";
import { emptyQuotaState, type QuotaState, type QuotaStore } from "./state";
/** BEGIN IMMEDIATE serializes workers sharing the same durable SQLite file. */
export class SqliteQuotaStore implements QuotaStore {
  kind = "sqlite";
  constructor(private database: DatabaseSync) {
    database.exec(
      "CREATE TABLE IF NOT EXISTS gemini_quota_state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)",
    );
  }
  async mutate<T>(operation: (state: QuotaState) => T): Promise<T> {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database
        .prepare("SELECT value FROM gemini_quota_state WHERE id=1")
        .get() as { value: string } | undefined;
      const state: QuotaState = row ? JSON.parse(row.value) : emptyQuotaState();
      const result = operation(state);
      this.database
        .prepare(
          "INSERT INTO gemini_quota_state(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        )
        .run(JSON.stringify(state));
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
  async read(): Promise<QuotaState> {
    const row = this.database
      .prepare("SELECT value FROM gemini_quota_state WHERE id=1")
      .get() as { value: string } | undefined;
    return row ? JSON.parse(row.value) : emptyQuotaState();
  }
}
const CAS =
  "local old=redis.call('GET',KEYS[1]); if (old or '')==ARGV[1] then redis.call('SET',KEYS[1],ARGV[2]); return 1 else return 0 end";
/** Redis REST GET + atomic compare-and-set Lua; shared by all application instances. No local counter fallback. */
export class RedisQuotaStore implements QuotaStore {
  kind = "redis";
  constructor(
    private url: string,
    private token: string,
    private namespace = "agentos:gemini:quota:v1",
    private fetcher: typeof fetch = fetch,
  ) {
    if (!url.startsWith("https://"))
      throw new AppError("Gemini Redis REST URL must use HTTPS.", 503);
  }
  private async command(command: (string | number)[]) {
    try {
      const response = await this.fetcher(this.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (body.error) throw new Error();
      return body.result;
    } catch {
      throw new AppError(
        "AI capacity tracking is temporarily unavailable. Please retry shortly.",
        503,
      );
    }
  }
  async read(): Promise<QuotaState> {
    const value = await this.command(["GET", this.namespace]);
    return value ? JSON.parse(value) : emptyQuotaState();
  }
  async mutate<T>(operation: (state: QuotaState) => T): Promise<T> {
    for (let attempt = 0; attempt < 40; attempt++) {
      const raw = await this.command(["GET", this.namespace]);
      const state: QuotaState = raw ? JSON.parse(raw) : emptyQuotaState();
      const result = operation(state);
      if (
        (await this.command([
          "EVAL",
          CAS,
          1,
          this.namespace,
          raw || "",
          JSON.stringify(state),
        ])) === 1
      )
        return result;
      await delay(Math.min(100, 5 + attempt * 3) + Math.random() * 10);
    }
    throw new AppError("AI scheduler is busy. Please retry shortly.", 503);
  }
}
