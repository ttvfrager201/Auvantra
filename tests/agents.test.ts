import { test } from "node:test";
import assert from "node:assert/strict";
import { toAgent, agentError } from "../src/lib/supabase/agents";
test("database employee records map to the public contract", () => {
  assert.deepEqual(
    toAgent({
      id: "a",
      name: "Riley",
      template: "Sales",
      instructions: "Bounded instructions",
      status: "paused",
      tool_limit: 3,
    }),
    {
      id: "a",
      name: "Riley",
      role: "Sales",
      instructions: "Bounded instructions",
      status: "paused",
      toolLimit: 3,
    },
  );
});
test("employee errors preserve authorization and quota boundaries without leaking internals", () => {
  for (const [code, status] of [
    ["P0002", 404],
    ["42501", 403],
    ["23514", 400],
    ["P0001", 409],
    ["XX000", 503],
  ] as const) {
    assert.throws(
      () => agentError({ code, message: "Database details" }),
      (e: unknown) =>
        e instanceof Error && "status" in e && e.status === status,
    );
  }
});
