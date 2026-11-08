import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { gmailReplyEvidence } from "./workflows/evidence";
import type { Action } from "./workflows/schema";
import type { SavedObservation } from "./workflows/receipts";
type Scope = { orgId: string; id: string; conversationId: string };
function initialize(db: DatabaseSync) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS chat_source_evidence (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL, conversation_id TEXT NOT NULL, account_id TEXT NOT NULL, observation TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  );
}
export function saveChatSource(
  db: DatabaseSync,
  scope: Scope,
  action: Action,
  output: SavedObservation["output"],
) {
  if (
    action.write ||
    action.toolkit !== "gmail" ||
    !output?.successful ||
    output.truncated
  )
    return;
  initialize(db);
  db.prepare("INSERT INTO chat_source_evidence VALUES(?,?,?,?,?,?,?)").run(
    randomUUID(),
    scope.orgId,
    scope.id,
    scope.conversationId,
    action.accountId,
    JSON.stringify({ action, output }),
    Date.now(),
  );
}
export function assertChatReplySource(
  db: DatabaseSync,
  scope: Scope,
  action: Action,
) {
  if (!action.write || action.toolkit !== "gmail" || !/REPLY/.test(action.tool))
    return;
  initialize(db);
  const rows = db
    .prepare(
      "SELECT observation FROM chat_source_evidence WHERE org_id=? AND user_id=? AND conversation_id=? AND account_id=? ORDER BY created_at DESC LIMIT 100",
    )
    .all(scope.orgId, scope.id, scope.conversationId, action.accountId) as {
    observation: string;
  }[];
  const result = gmailReplyEvidence(
    action,
    rows.map((row) => JSON.parse(row.observation)),
  );
  if (result.error)
    throw new Error(
      "Retrieve the original email and its thread before preparing this reply.",
    );
}
