import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  outputContract,
  validatePayload,
} from "../../src/lib/runtime/output-schema";
import { providerFault, type Json } from "../../src/lib/runtime/effects";
import { retrieve, capabilities } from "../../src/lib/runtime/alex/router";
import {
  type Authority,
  type CatalogTool,
} from "../../src/lib/runtime/validator";
import fixtures from "./fixtures/tool-responses.json";

test("Catalog check reports every fixture including both Gmail envelope shapes", () => {
  const log = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "scripts/runtime-catalog-check.ts",
      "tests/runtime/fixtures/tool-responses.json",
    ],
    { encoding: "utf8" },
  );
  const rows = log
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.deepEqual(rows.pop(), { tools: 6, anomalies: 0 });
  assert.ok(rows.every((r) => r.shape === "envelope" && !r.anomaly));
  assert.deepEqual(
    rows.map((r) => r.tool),
    fixtures.map((f) => f.tool),
  );
});
test("Data-only, missing, invalid, wrapped, nullable and optional response shapes", () => {
  const schema = {
    type: "object",
    properties: { id: { type: "string" }, note: { type: ["string", "null"] } },
    required: ["id"],
  };
  assert.equal(outputContract(schema).shape, "data-only");
  assert.equal(outputContract(null).shape, "none");
  assert.equal(
    outputContract({ $ref: "#/$defs/missing" }).shape,
    "unparseable",
  );
  assert.equal(outputContract({ type: 21 }).shape, "unparseable");
  const payloads: Json[] = [{ id: "a" }, { id: "a", note: null }];
  for (const data of payloads) {
    assert.deepEqual(validatePayload(schema, data), data);
    assert.deepEqual(validatePayload(schema, { response_data: data }), data);
  }
  assert.deepEqual(validatePayload({ type: "array" }, []), []);
  assert.equal(validatePayload({}, null), null);
  assert.throws(() => validatePayload(schema, {}));
  const envelope = {
    type: "object",
    properties: {
      data: schema,
      successful: { const: true },
      error: { type: "string" },
    },
    required: ["data", "successful"],
    additionalProperties: false,
  };
  assert.deepEqual(validatePayload(envelope, { id: "a" }), { id: "a" });
});
test("Provider 404 has a distinct classification and errors never contain raw provider text", () => {
  const fault = providerFault({
    response: {
      status: 404,
      data: { error: { code: "NOT_FOUND", message: "secret user data" } },
    },
  });
  assert.equal(fault.reason, 404);
  assert.equal(fault.classification, "not_found");
  assert.equal(fault.providerCode, "NOT_FOUND");
  assert.ok(!JSON.stringify(fault).includes("secret"));
  const nested = providerFault({
    successful: false,
    data: { error: { status: 403, code: "PERMISSION_DENIED" } },
  });
  assert.equal(nested.classification, "permission");
  assert.equal(nested.providerCode, "PERMISSION_DENIED");
  assert.equal(nested.definitelyNotApplied, false);
  assert.equal(providerFault({ status: 401 }).definitelyNotApplied, true);
});
test("Overlapping list and search declarations collapse per account while fetch stays reachable", () => {
  const tools = [
    "MAIL_LIST_MESSAGES",
    "MAIL_SEARCH_MESSAGES",
    "MAIL_FETCH_MESSAGE",
  ].map(
    (tool) =>
      ({
        tool,
        toolkit: "mail",
        version: "1",
        description: "retrieve emails",
        schema: { type: "object" },
        output_schema: {},
        scope: "r",
        effect_hints: ["readOnlyHint"],
        concurrency: 1,
        cost_micros: 1,
      }) satisfies CatalogTool,
  );
  const catalog = capabilities(tools, {
    org: "o",
    scopes: ["r"],
    grants: tools.map((t) => ({ ...t, account: "a" })),
    limits: {} as Authority["limits"],
  });
  assert.equal(retrieve("show my latest 5 emails", catalog, 12).length, 2);
  assert.equal(retrieve("messages", catalog, 12, true).length, 3);
});
