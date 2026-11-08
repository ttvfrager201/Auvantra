import { DEFAULT_EMPLOYEE_TOOL_LIMIT } from "./employee-limits";
import { runtimeRole } from "./deployment";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Viewer, Workspace } from "./types";
let database: DatabaseSync;
export function db() {
  if (runtimeRole() === "frontend")
    throw new Error(
      "Persistent storage is only available on the Railway backend. Frontend requests must use the backend API.",
    );
  if (!database) {
    const dir = path.resolve(
      /* turbopackIgnore: true */ process.env.AGENTOS_DATA_DIR || ".data",
    );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    database = new DatabaseSync(path.join(dir, "agentos.sqlite"));
    database.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS organizations(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS members(org_id TEXT REFERENCES organizations(id), user_id TEXT REFERENCES users(id), role TEXT NOT NULL CHECK(role IN ('owner','member')), PRIMARY KEY(org_id,user_id));
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), org_id TEXT NOT NULL REFERENCES organizations(id), expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(org_id TEXT NOT NULL, request_key TEXT NOT NULL, task_id TEXT NOT NULL, input_hash TEXT NOT NULL, PRIMARY KEY(org_id,request_key));
      CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_logs(id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), actor_id TEXT NOT NULL REFERENCES users(id), action TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT,'Audit logs are append-only'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT,'Audit logs are append-only'); END;`);
  }
  return database;
}
export function transaction<T>(fn: () => T): T {
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}
export function readWorkspace(orgId: string): Workspace {
  const row = db()
    .prepare("SELECT data FROM organizations WHERE id=?")
    .get(orgId) as { data: string } | undefined;
  if (!row) throw new Error("Workspace not found");
  return JSON.parse(row.data);
}
export function saveWorkspace(orgId: string, workspace: Workspace) {
  db()
    .prepare("UPDATE organizations SET data=? WHERE id=?")
    .run(JSON.stringify(workspace), orgId);
}
export function seedWorkspace(name: string): Workspace {
  return {
    business: {
      name,
      services: "Home cleaning, deep cleaning, and move-out cleaning",
      hours: "Monday–Friday, 9:00 AM–5:00 PM",
      pricing:
        "Standard cleaning from $120. Deep cleaning from $220. Confirm scope before quoting.",
      duration: 60,
      timezone: "UTC",
    },
    agents: [
      {
        id: randomUUID(),
        name: "Alex",
        role: "Supervisor",
        instructions:
          "Route inquiries to sales and booking. Require owner approval for every external action.",
        status: "active",
        toolLimit: DEFAULT_EMPLOYEE_TOOL_LIMIT,
      },
    ],
    tasks: [],
    approvals: [],
    integrations: [
      { provider: "gmail", status: "disconnected", account: "" },
      { provider: "calendar", status: "disconnected", account: "" },
    ],
    plan: "free",
    audit: [],
  };
}

/** Local simulator records reference verified Supabase IDs, never local passwords. */
export function ensureDemoWorkspace(
  user: Viewer,
  name: string,
  ownerId: string,
) {
  transaction(() => {
    for (const id of new Set([user.id, ownerId])) {
      db()
        .prepare(
          "INSERT OR IGNORE INTO users(id,email,name,password) VALUES(?,?,?,?)",
        )
        .run(
          id,
          id + "@supabase.invalid",
          id === user.id ? user.name : "Workspace owner",
          "",
        );
    }
    db()
      .prepare(
        "INSERT OR IGNORE INTO organizations(id,owner_id,data) VALUES(?,?,?)",
      )
      .run(user.orgId, ownerId, JSON.stringify(seedWorkspace(name)));
    db()
      .prepare(
        "INSERT INTO members(org_id,user_id,role) VALUES(?,?,?) ON CONFLICT(org_id,user_id) DO UPDATE SET role=excluded.role",
      )
      .run(user.orgId, user.id, user.role);
  });
}
