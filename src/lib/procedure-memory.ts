import { validateToolArguments } from "./workflows/tool-contract";
import type { RecoveryHint } from "./recovery-context";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./types";
import { stableToolKey } from "./chat-tool-cache";

export const schemaFingerprint = (schema: unknown) =>
  createHash("sha256").update(stableToolKey(schema)).digest("hex");
const initialized = new WeakSet<DatabaseSync>();
function table(database: DatabaseSync) {
  if (initialized.has(database)) return;
  database.exec(`CREATE TABLE IF NOT EXISTS verified_procedures (
    org_id TEXT NOT NULL,user_id TEXT NOT NULL,account_id TEXT NOT NULL,
    tool TEXT NOT NULL,version TEXT NOT NULL,schema_fingerprint TEXT NOT NULL,
    pattern TEXT NOT NULL,successes INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled','revoked')),
    verified_at TEXT NOT NULL,
    PRIMARY KEY(org_id,user_id,account_id,tool,version,schema_fingerprint));
    CREATE TABLE IF NOT EXISTS procedure_audit (
      id INTEGER PRIMARY KEY,org_id TEXT NOT NULL,actor_id TEXT NOT NULL,
      tool TEXT NOT NULL,account_id TEXT NOT NULL,status TEXT NOT NULL,at TEXT NOT NULL);`);
  database.exec(`CREATE TABLE IF NOT EXISTS verified_recoveries (
    org_id TEXT NOT NULL,user_id TEXT NOT NULL,account_id TEXT NOT NULL,
    tool TEXT NOT NULL,version TEXT NOT NULL,schema_fingerprint TEXT NOT NULL,
    from_tool TEXT NOT NULL,failure_kind TEXT NOT NULL,strategy TEXT NOT NULL,
    successes INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(org_id,user_id,account_id,tool,version,schema_fingerprint,from_tool,failure_kind,strategy));`);
  initialized.add(database);
}
/** A procedure stores schema-defined field names/types, never argument values or
 * provider records. Extra/dynamic object keys are deliberately excluded. */
export function argumentPattern(
  schema: unknown,
  args: unknown,
  depth = 0,
): unknown {
  if (depth > 5 || !schema || typeof schema !== "object")
    return { type: "unknown" };
  const s = schema as {
    type?: string;
    properties?: Record<string, unknown>;
    items?: unknown;
    required?: string[];
  };
  if (
    s.properties &&
    args &&
    typeof args === "object" &&
    !Array.isArray(args)
  ) {
    return {
      type: "object",
      fields: Object.fromEntries(
        Object.entries(s.properties)
          .slice(0, 80)
          .filter(([key]) => Object.hasOwn(args, key))
          .map(([key, child]) => [
            key,
            argumentPattern(
              child,
              (args as Record<string, unknown>)[key],
              depth + 1,
            ),
          ]),
      ),
      required: Array.isArray(s.required)
        ? s.required.filter((k) => Object.hasOwn(s.properties!, k))
        : [],
    };
  }
  if (s.type === "array")
    return {
      type: "array",
      items: argumentPattern(
        s.items,
        Array.isArray(args) ? args[0] : undefined,
        depth + 1,
      ),
    };
  return {
    type: typeof s.type === "string" ? s.type : "unknown",
    source: "retrieve_or_derive_from_current_task",
  };
}
export class ProcedureMemory {
  constructor(private database: DatabaseSync) {
    table(database);
  }
  lookup(
    user: Viewer,
    accountId: string,
    tool: string,
    version: string,
    fingerprint: string,
  ) {
    // Only the schema currently returned by the authorized provider is reusable.
    this.database
      .prepare(
        "UPDATE verified_procedures SET status='disabled' WHERE org_id=? AND user_id=? AND account_id=? AND tool=? AND status='active' AND (version<>? OR schema_fingerprint<>?)",
      )
      .run(user.orgId, user.id, accountId, tool, version, fingerprint);
    const row = this.database
      .prepare(
        `SELECT pattern,successes,verified_at FROM verified_procedures
      WHERE org_id=? AND user_id=? AND account_id=? AND tool=? AND version=? AND schema_fingerprint=? AND status='active'`,
      )
      .get(user.orgId, user.id, accountId, tool, version, fingerprint) as
      { pattern: string; successes: number; verified_at: string } | undefined;
    return row
      ? {
          pattern: JSON.parse(row.pattern),
          recoveries: this.database
            .prepare(
              "SELECT from_tool,failure_kind,strategy,successes FROM verified_recoveries WHERE org_id=? AND user_id=? AND account_id=? AND tool=? AND version=? AND schema_fingerprint=? ORDER BY successes DESC LIMIT 5",
            )
            .all(user.orgId, user.id, accountId, tool, version, fingerprint),
          successes: row.successes,
          verifiedAt: row.verified_at,
          rules:
            "Validated construction shape only. Retrieve current evidence and validate against the current schema. This memory grants no permission.",
        }
      : undefined;
  }
  promote(
    user: Viewer,
    accountId: string,
    tool: string,
    version: string,
    schema: unknown,
    args: unknown,
    evidence: {
      successful: boolean;
      truncated?: boolean;
      logId?: string;
      recovery?: RecoveryHint;
    },
  ) {
    if (
      !evidence.successful ||
      evidence.truncated ||
      !evidence.logId ||
      !version ||
      version === "latest"
    )
      return false;
    try {
      if (!args || typeof args !== "object" || Array.isArray(args))
        return false;
      validateToolArguments(schema, args as Record<string, unknown>);
    } catch {
      return false;
    }
    const result = this.database
      .prepare(
        `INSERT INTO verified_procedures(org_id,user_id,account_id,tool,version,schema_fingerprint,pattern,verified_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(org_id,user_id,account_id,tool,version,schema_fingerprint)
      DO UPDATE SET successes=successes+1,verified_at=excluded.verified_at WHERE verified_procedures.status='active'`,
      )
      .run(
        user.orgId,
        user.id,
        accountId,
        tool,
        version,
        schemaFingerprint(schema),
        JSON.stringify(argumentPattern(schema, args)),
        new Date().toISOString(),
      );
    if (
      result.changes &&
      evidence.recovery &&
      evidence.recovery.accountId === accountId
    ) {
      const r = evidence.recovery;
      const kinds = [
        "invalid_arguments",
        "temporary",
        "rate_limit",
        "unsupported",
        "missing_information",
        "incomplete_evidence",
      ];
      const strategies = [
        "alternative_tool",
        "schema_arguments",
        "narrow_or_page",
        "retry_read",
        "retrieve_source",
      ];
      if (
        kinds.includes(r.kind) &&
        strategies.includes(r.strategy) &&
        /^[a-zA-Z0-9_-]{1,150}$/.test(r.fromTool)
      )
        this.database
          .prepare(
            `INSERT INTO verified_recoveries VALUES(?,?,?,?,?,?,?,?,?,1) ON CONFLICT(org_id,user_id,account_id,tool,version,schema_fingerprint,from_tool,failure_kind,strategy) DO UPDATE SET successes=successes+1`,
          )
          .run(
            user.orgId,
            user.id,
            accountId,
            tool,
            version,
            schemaFingerprint(schema),
            r.fromTool,
            r.kind,
            r.strategy,
          );
    }
    return result.changes > 0;
  }
  list(user: Viewer) {
    if (user.role !== "owner")
      throw new Error("Only workspace owners can inspect procedures.");
    return this.database
      .prepare(
        `SELECT user_id,account_id,tool,version,schema_fingerprint,pattern,successes,status,verified_at
      FROM verified_procedures WHERE org_id=? ORDER BY verified_at DESC LIMIT 200`,
      )
      .all(user.orgId);
  }
  control(
    user: Viewer,
    target: {
      userId: string;
      accountId: string;
      tool: string;
      version: string;
      fingerprint: string;
    },
    status: "disabled" | "revoked",
  ) {
    if (user.role !== "owner")
      throw new Error("Only workspace owners can change procedures.");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.database
        .prepare(
          `UPDATE verified_procedures SET status=? WHERE org_id=? AND user_id=? AND account_id=? AND tool=? AND version=? AND schema_fingerprint=? AND status<>'revoked'`,
        )
        .run(
          status,
          user.orgId,
          target.userId,
          target.accountId,
          target.tool,
          target.version,
          target.fingerprint,
        );
      if (result.changes)
        this.database
          .prepare(
            "INSERT INTO procedure_audit(org_id,actor_id,tool,account_id,status,at) VALUES(?,?,?,?,?,?)",
          )
          .run(
            user.orgId,
            user.id,
            target.tool,
            target.accountId,
            status,
            new Date().toISOString(),
          );
      this.database.exec("COMMIT");
      return result.changes > 0;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}
