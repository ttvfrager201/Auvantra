import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  permissionMode,
  permissionRows,
  savePermission,
} from "../src/lib/integration-permissions";
import type { Viewer } from "../src/lib/types";
const viewer: Viewer = {
  id: "customer-1",
  orgId: "org-1",
  name: "Test",
  email: "test@example.com",
  role: "member",
};

test("defaults require approval, with persistent account and employee overrides", () => {
  const database = new DatabaseSync(":memory:");
  try {
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "ask",
    );
    savePermission(database, viewer, "gmail-1", "*", "allow");
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "allow",
    );
    savePermission(database, viewer, "gmail-1", "employee-1", "block");
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "block",
    );
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-2"),
      "allow",
    );
    savePermission(database, viewer, "gmail-1", "employee-1", "ask");
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "ask",
    );
    assert.equal(permissionRows(database, viewer).length, 2);
  } finally {
    database.close();
  }
});

test("grants never cross customers, workspaces, integrations or connected accounts", () => {
  const database = new DatabaseSync(":memory:");
  try {
    savePermission(database, viewer, "gmail-1", "*", "allow");
    for (const other of [
      { ...viewer, id: "customer-2" },
      { ...viewer, orgId: "org-2" },
    ]) {
      assert.equal(
        permissionMode(database, other, "gmail-1", "employee-1"),
        "ask",
      );
      assert.deepEqual(permissionRows(database, other), []);
    }
    assert.equal(
      permissionMode(database, viewer, "gmail-2", "employee-1"),
      "ask",
    );
    assert.equal(
      permissionMode(database, viewer, "slack-1", "employee-1"),
      "ask",
    );
  } finally {
    database.close();
  }
});

test("existing permission databases gain read-only access without losing grants", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`CREATE TABLE integration_permissions (
      org_id TEXT NOT NULL, user_id TEXT NOT NULL, account_id TEXT NOT NULL,
      agent_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('ask','allow','block')),
      PRIMARY KEY(org_id,user_id,account_id,agent_id));
      INSERT INTO integration_permissions VALUES('org-1','customer-1','gmail-1','*','allow');`);
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "allow",
    );
    savePermission(database, viewer, "gmail-1", "employee-1", "read");
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-1"),
      "read",
    );
    assert.equal(
      permissionMode(database, viewer, "gmail-1", "employee-2"),
      "allow",
    );
    assert.equal(permissionRows(database, viewer).length, 2);
  } finally {
    database.close();
  }
});
