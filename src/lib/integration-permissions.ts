import type { DatabaseSync } from "node:sqlite";
import type { Viewer } from "./types";

export type ApprovalMode = "read" | "ask" | "allow" | "block";
const initialized = new WeakSet<DatabaseSync>();
function table(database: DatabaseSync) {
  if (initialized.has(database)) return;
  database.exec(`CREATE TABLE IF NOT EXISTS integration_permissions (
    org_id TEXT NOT NULL, user_id TEXT NOT NULL, account_id TEXT NOT NULL,
    agent_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('read','ask','allow','block')),
    PRIMARY KEY(org_id,user_id,account_id,agent_id))`);
  const schema = database
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='integration_permissions'",
    )
    .get() as { sql: string };
  if (!schema.sql.includes("'read'")) {
    database.exec("BEGIN IMMEDIATE");
    try {
      database.exec(`CREATE TABLE integration_permissions_updated (
        org_id TEXT NOT NULL, user_id TEXT NOT NULL, account_id TEXT NOT NULL,
        agent_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('read','ask','allow','block')),
        PRIMARY KEY(org_id,user_id,account_id,agent_id));
        INSERT INTO integration_permissions_updated SELECT * FROM integration_permissions;
        DROP TABLE integration_permissions;
        ALTER TABLE integration_permissions_updated RENAME TO integration_permissions;
        COMMIT;`);
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  initialized.add(database);
}
export function permissionRows(database: DatabaseSync, viewer: Viewer) {
  table(database);
  return database
    .prepare(
      "SELECT account_id AS accountId,agent_id AS agentId,mode FROM integration_permissions WHERE org_id=? AND user_id=?",
    )
    .all(viewer.orgId, viewer.id) as {
    accountId: string;
    agentId: string;
    mode: ApprovalMode;
  }[];
}
export function permissionMode(
  database: DatabaseSync,
  viewer: Viewer,
  accountId: string,
  agentId: string,
): ApprovalMode {
  const rows = permissionRows(database, viewer).filter(
    (r) => r.accountId === accountId,
  );
  return (
    rows.find((r) => r.agentId === agentId)?.mode ??
    rows.find((r) => r.agentId === "*")?.mode ??
    "ask"
  );
}
export function savePermission(
  database: DatabaseSync,
  viewer: Viewer,
  accountId: string,
  agentId: string,
  mode: ApprovalMode,
) {
  table(database);
  database
    .prepare(
      "INSERT INTO integration_permissions VALUES(?,?,?,?,?) ON CONFLICT(org_id,user_id,account_id,agent_id) DO UPDATE SET mode=excluded.mode",
    )
    .run(viewer.orgId, viewer.id, accountId, agentId, mode);
}
