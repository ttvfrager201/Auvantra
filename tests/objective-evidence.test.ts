import { test } from "node:test";
import assert from "node:assert/strict";
import {
  objectiveEvidenceError,
  dataEvidence,
} from "../src/lib/objective-evidence";
import { executionDiagnostic } from "../src/lib/execution-diagnostic";
const read = (data: unknown, tool = "GET") => ({
  action: { write: false, tool },
  output: { successful: true, data },
});
test("sales completion needs transaction content rather than account metadata", () => {
  assert.ok(
    objectiveEvidenceError("Check if I made sales", [
      read({ id: "account", balance: 40 }),
    ]),
  );
  assert.equal(
    objectiveEvidenceError("Check if I made sales", [read({ charges: [] })]),
    undefined,
  );
  assert.equal(
    objectiveEvidenceError("Check if I made sales", [
      read({ data: [{ id: "payment", amount: 500, status: "succeeded" }] }),
    ]),
    undefined,
  );
  assert.ok(
    objectiveEvidenceError("Check if I made sales", [
      {
        ...read({ charges: [] }),
        output: { successful: false, data: { charges: [] } },
      },
    ]),
  );
});
test("recent activity cannot be established by a board listing", () => {
  assert.ok(
    objectiveEvidenceError("What's new in Monday?", [
      read({
        boards: [{ id: 1, name: "Board", updated_at: "2026-11-03T10:00:00Z" }],
      }),
    ]),
  );
  assert.equal(
    objectiveEvidenceError("What's new in Monday?", [
      read({
        updates: [
          { id: 2, body: "Changed task", created_at: "2026-11-03T10:00:00Z" },
        ],
      }),
    ]),
    undefined,
  );
  assert.equal(
    objectiveEvidenceError("What's new in Monday?", [
      read({ updates: [] }, "GET_ACTIVITY"),
    ]),
    undefined,
  );
  assert.ok(
    dataEvidence({ values: [["Name"], ["Lead"]] }).some(
      (e) => e.kind === "table",
    ),
  );
});
test("failure identity is canonical and classifies reconnection, limits and validation", () => {
  assert.equal(executionDiagnostic({ status: 401 }).kind, "reconnection");
  assert.equal(executionDiagnostic({ status: 422 }).kind, "invalid_arguments");
  assert.equal(executionDiagnostic({ status: 429 }).retryable, true);
  const a = executionDiagnostic(new Error("invalid app inputs"), {
    tool: "READ",
    args: { a: 1, b: 2 },
  });
  const b = executionDiagnostic(new Error("invalid app inputs"), {
    tool: "READ",
    args: { b: 2, a: 1 },
  });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(
    a.fingerprint,
    executionDiagnostic(new Error("invalid app inputs"), { tool: "OTHER" })
      .fingerprint,
  );
  assert.doesNotMatch(
    executionDiagnostic(new Error("access_token=secret Bearer secret2"))
      .message,
    /secret/,
  );
});

test("diagnostic details redact quoted provider credentials before persistence", () => {
  const result = executionDiagnostic({
    message: JSON.stringify({
      access_token: "do-not-store-token",
      apiKey: "do-not-store-key",
      error: "Invalid parameter limit",
    }),
  });
  assert.doesNotMatch(result.message, /do-not-store/);
  assert.match(result.message, /Invalid parameter limit/);
});
