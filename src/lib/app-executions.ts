import { executionDiagnostic } from "./execution-diagnostic";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

/** Read leases are separate from permanent write tombstones. Retry count survives restarts. */
async function executeRead(
  database: DatabaseSync,
  id: string,
  execute: () => Promise<Record<string, unknown>>,
  signal?: AbortSignal,
) {
  database.exec(`CREATE TABLE IF NOT EXISTS app_read_executions (
    id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0, result TEXT
  )`);
  database.exec(`CREATE TABLE IF NOT EXISTS app_read_retention (
    id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS app_read_retention_expiry ON app_read_retention(expires_at)`);
  // Bounded cleanup on read traffic. Never expire permanent write tombstones.
  const expired = database
    .prepare(
      "SELECT r.id FROM app_read_retention r JOIN app_read_executions e ON e.id=r.id WHERE r.expires_at<? AND e.lease_until<=? LIMIT 100",
    )
    .all(Date.now(), Date.now()) as { id: string }[];
  for (const row of expired) {
    database
      .prepare("DELETE FROM app_read_executions WHERE id=? AND lease_until<=?")
      .run(row.id, Date.now());
    database.prepare("DELETE FROM app_read_retention WHERE id=?").run(row.id);
  }
  // Backfill pre-retention reads in bounded batches without touching writes.
  database
    .prepare(
      "INSERT OR IGNORE INTO app_read_retention(id,expires_at) SELECT id,? FROM app_read_executions WHERE id NOT IN (SELECT id FROM app_read_retention) LIMIT 100",
    )
    .run(Date.now() + 7 * 86400000);
  database
    .prepare(
      "INSERT OR IGNORE INTO app_read_retention(id,expires_at) VALUES(?,?)",
    )
    .run(id, Date.now() + 7 * 86400000);
  database
    .prepare("INSERT OR IGNORE INTO app_read_executions(id) VALUES(?)")
    .run(id);
  for (;;) {
    signal?.throwIfAborted();
    const row = database
      .prepare(
        "SELECT attempts,lease_until,result FROM app_read_executions WHERE id=?",
      )
      .get(id) as {
      attempts: number;
      lease_until: number;
      result: string | null;
    };
    if (row.result) return JSON.parse(row.result) as Record<string, unknown>;
    if (row.attempts >= 3)
      return {
        successful: false,
        error: "Read retry budget exhausted. Start a new request to try again.",
        receiptId: id,
      };
    const claim = database
      .prepare(
        "UPDATE app_read_executions SET attempts=attempts+1,lease_until=? WHERE id=? AND lease_until<=? AND attempts=? AND attempts<3 AND result IS NULL",
      )
      .run(Date.now() + 120000, id, Date.now(), row.attempts);
    if (!claim.changes)
      return {
        successful: false,
        retryable: true,
        error:
          "This read is already in progress. Resume after its lease expires.",
        receiptId: id,
      };
    let result: Record<string, unknown>;
    try {
      result = await execute();
    } catch (error) {
      const diagnostic = executionDiagnostic(error);
      result = { successful: false, diagnostic, error: diagnostic.message };
    }
    const diagnostic =
      result.diagnostic && typeof result.diagnostic === "object"
        ? (result.diagnostic as ReturnType<typeof executionDiagnostic>)
        : executionDiagnostic(result);
    const retryable =
      result.successful === false &&
      (diagnostic.retryable || signal?.aborted === true);
    const output = {
      ...result,
      receiptId: id,
      outcomeUnknown: false,
      retryCount: row.attempts,
    };
    const waitMs = Math.max(
      250 * 2 ** row.attempts,
      diagnostic.retryAfterMs || 0,
    );
    // A late read completion must not overwrite the next owner's result.
    database
      .prepare(
        "UPDATE app_read_executions SET result=?,lease_until=? WHERE id=? AND attempts=?",
      )
      .run(
        retryable && row.attempts < 2 ? null : JSON.stringify(output),
        retryable ? Date.now() + waitMs : 0,
        id,
        row.attempts + 1,
      );
    signal?.throwIfAborted();
    if (!retryable || row.attempts >= 2) return output;
    if (waitMs > 30000) {
      database
        .prepare(
          "UPDATE app_read_executions SET lease_until=? WHERE id=? AND attempts=?",
        )
        .run(Date.now() + waitMs, id, row.attempts + 1);
      return {
        ...output,
        retryable: true,
        error: "The provider requested a longer wait. Resume this read later.",
      };
    }
    await delay(waitMs, undefined, { signal });
  }
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}

/** Claim before sending: retries never blindly repeat an external operation. */
export async function executeOnce(
  database: DatabaseSync,
  identity: {
    organizationId: string;
    userId: string;
    conversationId: string;
    requestId: string;
    toolVersion?: string;
    accountId?: string;
    readOnly?: boolean;
    signal?: AbortSignal;
  },
  tool: string,
  args: Record<string, unknown>,
  execute: () => Promise<Record<string, unknown>>,
) {
  database.exec(`CREATE TABLE IF NOT EXISTS app_tool_executions (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
    status TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL
  )`);
  const legacyId = createHash("sha256")
    .update(
      JSON.stringify([
        identity.organizationId,
        identity.userId,
        identity.conversationId,
        identity.requestId,
        tool,
        identity.toolVersion,
        stable(args),
      ]),
    )
    .digest("hex");
  // New executions bind the actual server-selected account. Preserve old
  // reservations as tombstones: an upgrade must never replay an older write.
  if (
    identity.accountId &&
    !identity.readOnly &&
    database
      .prepare(
        "SELECT 1 FROM app_tool_executions WHERE id=? AND org_id=? AND user_id=?",
      )
      .get(legacyId, identity.organizationId, identity.userId)
  )
    return {
      successful: false,
      outcomeUnknown: true,
      error:
        "An earlier execution exists without an account-bound receipt. Verify it in the app before requesting another change.",
    };
  const id = identity.accountId
    ? createHash("sha256")
        .update(
          JSON.stringify([
            identity.organizationId,
            identity.userId,
            identity.conversationId,
            identity.requestId,
            identity.accountId,
            tool,
            identity.readOnly ? identity.toolVersion : null,
            stable(args),
          ]),
        )
        .digest("hex")
    : legacyId;
  if (identity.readOnly) {
    // Reclassification must never bypass an earlier uncertain write claim.
    const oldWriteId = createHash("sha256")
      .update(
        JSON.stringify([
          identity.organizationId,
          identity.userId,
          identity.conversationId,
          identity.requestId,
          identity.accountId,
          tool,
          null,
          stable(args),
        ]),
      )
      .digest("hex");
    const uncertain = database
      .prepare(
        "SELECT status,result FROM app_tool_executions WHERE (id=? OR id=?) AND org_id=? AND user_id=?",
      )
      .all(oldWriteId, legacyId, identity.organizationId, identity.userId) as {
      status: string;
      result?: string;
    }[];
    if (
      uncertain.some(
        (row) =>
          row.status !== "finished" ||
          !row.result ||
          JSON.parse(row.result).outcomeUnknown === true,
      )
    )
      return {
        successful: false,
        outcomeUnknown: true,
        error:
          "An earlier operation has an uncertain outcome. Reconcile its receipt before retrying; updated read metadata does not clear the original claim.",
      };
    const previous = database
      .prepare(
        "SELECT result FROM app_tool_executions WHERE id=? AND org_id=? AND user_id=?",
      )
      .get(id, identity.organizationId, identity.userId) as
      { result?: string } | undefined;
    if (previous?.result) {
      const saved = JSON.parse(previous.result) as Record<string, unknown>;
      if (saved.successful === true) return saved;
    }
    return executeRead(database, id, execute, identity.signal);
  }
  const claim = database
    .prepare(
      "INSERT OR IGNORE INTO app_tool_executions(id,org_id,user_id,status,created_at) VALUES(?,?,?,'started',?)",
    )
    .run(id, identity.organizationId, identity.userId, Date.now());
  if (!claim.changes) {
    const previous = database
      .prepare(
        "SELECT status,result FROM app_tool_executions WHERE id=? AND org_id=? AND user_id=?",
      )
      .get(id, identity.organizationId, identity.userId) as
      { status: string; result?: string } | undefined;
    if (previous?.result)
      return JSON.parse(previous.result) as Record<string, unknown>;
    return {
      successful: false,
      outcomeUnknown: true,
      error:
        "This operation was already started. Its outcome is not confirmed, so it will not be repeated automatically. Check the app before requesting it again.",
    };
  }
  let result: Record<string, unknown>;
  try {
    result = await execute();
  } catch (error) {
    result = {
      diagnostic: executionDiagnostic(error, {
        tool,
        args,
        accountId: identity.accountId,
      }),
      successful: false,
      outcomeUnknown: true,
      error:
        "The connection ended before the app confirmed the outcome. Check the app before asking to repeat this operation.",
    };
  }
  result = { ...result, receiptId: id };
  database
    .prepare(
      "UPDATE app_tool_executions SET status='finished',result=? WHERE id=? AND org_id=? AND user_id=?",
    )
    .run(JSON.stringify(result), id, identity.organizationId, identity.userId);
  return result;
}
