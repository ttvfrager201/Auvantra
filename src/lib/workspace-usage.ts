import type { DatabaseSync } from "node:sqlite";
export type UsageKind =
  "model_requests" | "tool_calls" | "verified_operations" | "tokens" | "workflow_runs";
export class WorkspaceUsage {
  constructor(private database: DatabaseSync) {
    database.exec(`CREATE TABLE IF NOT EXISTS workspace_usage (
      org_id TEXT NOT NULL,period TEXT NOT NULL,kind TEXT NOT NULL,event_key TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount>=0),created_at INTEGER NOT NULL,
      PRIMARY KEY(org_id,period,kind,event_key))`);
  }
  record(
    orgId: string,
    kind: UsageKind,
    key: string,
    amount = 1,
    limit = Number.MAX_SAFE_INTEGER,
  ) {
    if (
      !Number.isSafeInteger(amount) ||
      amount < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 0
    )
      throw new Error("Invalid usage amount or allowance.");
    const period = new Date().toISOString().slice(0, 7);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.database
        .prepare(
          "SELECT amount FROM workspace_usage WHERE org_id=? AND period=? AND kind=? AND event_key=?",
        )
        .get(orgId, period, kind, key);
      if (!existing) {
        const total = Number(
          this.database
            .prepare(
              "SELECT COALESCE(SUM(amount),0) AS n FROM workspace_usage WHERE org_id=? AND period=? AND kind=?",
            )
            .get(orgId, period, kind)!.n,
        );
        if (total + amount > limit)
          throw new Error(
            `The workspace monthly ${kind.replaceAll("_", " ")} allowance has been reached. Review Billing & usage.`,
          );
        this.database
          .prepare("INSERT INTO workspace_usage VALUES(?,?,?,?,?,?)")
          .run(orgId, period, kind, key, amount, Date.now());
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
  snapshot(orgId: string) {
    return this.database
      .prepare(
        "SELECT kind,SUM(amount) AS amount FROM workspace_usage WHERE org_id=? AND period=? GROUP BY kind",
      )
      .all(orgId, new Date().toISOString().slice(0, 7));
  }
}

export type ModelUsage = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
};
/** Store observed provider usage only. Unknown prices stay null rather than
 * inventing a charge; rates are optional deployment-owned USD per million. */
export function recordModelUsage(
  database: DatabaseSync,
  orgId: string,
  key: string,
  model: string,
  usage: ModelUsage,
) {
  const number = (v?: number) => (Number.isSafeInteger(v) && v! >= 0 ? v! : 0);
  const input = number(usage.promptTokenCount),
    output = number(usage.candidatesTokenCount),
    thoughts = number(usage.thoughtsTokenCount);
  const total =
    usage.totalTokenCount === undefined
      ? input + output + thoughts
      : number(usage.totalTokenCount);
  new WorkspaceUsage(database).record(orgId, "tokens", key, total);
  database.exec(`CREATE TABLE IF NOT EXISTS workspace_model_usage (
    org_id TEXT NOT NULL,event_key TEXT NOT NULL,model TEXT NOT NULL,
    tokens_in INTEGER NOT NULL,tokens_out INTEGER NOT NULL,thought_tokens INTEGER NOT NULL,total_tokens INTEGER NOT NULL,
    estimated_cost_usd REAL,created_at INTEGER NOT NULL,PRIMARY KEY(org_id,event_key))`);
  let cost: number | null = null;
  try {
    const rate = JSON.parse(
      process.env.GEMINI_MODEL_COSTS_USD_PER_MILLION || "{}",
    )[model];
    if (
      rate &&
      typeof rate.input === "number" &&
      Number.isFinite(rate.input) &&
      rate.input >= 0 &&
      typeof rate.output === "number" &&
      Number.isFinite(rate.output) &&
      rate.output >= 0
    )
      cost = (input * rate.input + (output + thoughts) * rate.output) / 1000000;
  } catch {
    /* Unconfigured/invalid prices are unknown, never a customer charge. */
  }
  database
    .prepare(
      "INSERT OR IGNORE INTO workspace_model_usage VALUES(?,?,?,?,?,?,?,?,?)",
    )
    .run(
      orgId,
      key,
      model.slice(0, 200),
      input,
      output,
      thoughts,
      total,
      cost,
      Date.now(),
    );
}
