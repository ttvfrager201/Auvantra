import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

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
  },
  tool: string,
  args: Record<string, unknown>,
  execute: () => Promise<Record<string, unknown>>,
) {
  database.exec(`CREATE TABLE IF NOT EXISTS app_tool_executions (
    id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
    status TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL
  )`);
  const id = createHash("sha256")
    .update(
      JSON.stringify([
        identity.organizationId,
        identity.userId,
        identity.conversationId,
        identity.requestId,
        tool,
        stable(args),
      ]),
    )
    .digest("hex");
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
  } catch {
    result = {
      successful: false,
      outcomeUnknown: true,
      error:
        "The connection ended before the app confirmed the outcome. Check the app before asking to repeat this operation.",
    };
  }
  database
    .prepare(
      "UPDATE app_tool_executions SET status='finished',result=? WHERE id=? AND org_id=? AND user_id=?",
    )
    .run(JSON.stringify(result), id, identity.organizationId, identity.userId);
  return result;
}
