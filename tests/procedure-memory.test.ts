import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  ProcedureMemory,
  schemaFingerprint,
} from "../src/lib/procedure-memory";
const user = {
  orgId: "org",
  id: "user",
  name: "Owner",
  role: "owner" as const,
  email: "",
};
const schema = {
  type: "object",
  properties: {
    recipient: { type: "string" },
    payload: { type: "object", additionalProperties: true },
  },
};
test("only verified receipts teach value-free account-isolated schema-versioned procedures", () => {
  const database = new DatabaseSync(":memory:");
  try {
    const memory = new ProcedureMemory(database);
    const args = {
      recipient: "private@example.com",
      payload: { "private-key": "secret" },
    };
    for (const evidence of [
      { successful: false, logId: "log" },
      { successful: true },
      { successful: true, logId: "log", truncated: true },
    ])
      assert.equal(
        memory.promote(user, "account", "SEND", "v1", schema, args, evidence),
        false,
      );
    assert.equal(
      memory.lookup(user, "account", "SEND", "v1", schemaFingerprint(schema)),
      undefined,
    );
    memory.promote(user, "account", "SEND", "v1", schema, args, {
      successful: true,
      logId: "log",
    });
    const stored = memory.lookup(
      user,
      "account",
      "SEND",
      "v1",
      schemaFingerprint(schema),
    );
    assert.ok(stored);
    assert.doesNotMatch(
      JSON.stringify(memory.list(user)),
      /private@example|private-key|secret/,
    );
    assert.equal(
      memory.lookup(
        { ...user, orgId: "other" },
        "account",
        "SEND",
        "v1",
        schemaFingerprint(schema),
      ),
      undefined,
    );
    assert.equal(
      memory.lookup(
        { ...user, id: "other" },
        "account",
        "SEND",
        "v1",
        schemaFingerprint(schema),
      ),
      undefined,
    );
    assert.equal(
      memory.lookup(user, "account", "SEND", "v2", schemaFingerprint(schema)),
      undefined,
    );
    assert.equal(
      memory.lookup(
        user,
        "account",
        "SEND",
        "v1",
        schemaFingerprint({ ...schema, required: ["recipient"] }),
      ),
      undefined,
    );
    assert.throws(() => memory.list({ ...user, role: "member" }), /owners/);
    assert.equal(
      memory.control(
        user,
        {
          userId: user.id,
          accountId: "account",
          tool: "SEND",
          version: "v1",
          fingerprint: schemaFingerprint(schema),
        },
        "revoked",
      ),
      true,
    );
    memory.promote(user, "account", "SEND", "v1", schema, args, {
      successful: true,
      logId: "log2",
    });
    assert.equal(
      memory.lookup(user, "account", "SEND", "v1", schemaFingerprint(schema)),
      undefined,
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS n FROM procedure_audit").get()!.n,
      1,
    );
  } finally {
    database.close();
  }
});
