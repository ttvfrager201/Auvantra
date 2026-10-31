import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveReferences,
  type WorkflowContext,
} from "../src/lib/workflows/context";
import {
  processData,
  validateProcessingOutput,
} from "../src/lib/workflows/processing";

const context: WorkflowContext = {
  workflowId: "workflow",
  runId: "run",
  version: 1,
  instructions: ["Process records"],
  previousSteps: [
    {
      position: 0,
      output: {
        successful: true,
        data: [
          { id: "a", grade: 75 },
          { id: "b", grade: 90 },
        ],
      },
    },
  ],
  untrustedEvent: { id: "event" },
};
test("references preserve typed records across arbitrary integration boundaries", () => {
  const records = resolveReferences({ $ref: "steps.0.data" }, context, 1);
  assert.deepEqual(records, [
    { id: "a", grade: 75 },
    { id: "b", grade: 90 },
  ]);
  assert.deepEqual(
    resolveReferences(
      { source: { $ref: "event.id" }, score: { $ref: "steps.0.data.0.grade" } },
      context,
      1,
    ),
    { source: "event", score: 75 },
  );
});
test("references fail closed for missing, future, malformed and unsafe data", () => {
  for (const ref of [
    "steps.1.data",
    "steps.0.missing",
    "steps.0.__proto__",
    "unknown",
  ]) {
    assert.throws(() => resolveReferences({ $ref: ref }, context, 1));
  }
  assert.throws(() =>
    resolveReferences({ $ref: "event", extra: true }, context, 1),
  );
});
test("deterministic processing filters each record and compares exact numbers", () => {
  const input = resolveReferences({ $ref: "steps.0.data" }, context, 1);
  assert.deepEqual(
    processData({
      operation: "filter",
      input,
      path: "grade",
      operator: "lt",
      value: 80,
    }),
    [{ id: "a", grade: 75 }],
  );
  assert.equal(
    processData({ operation: "sum", input, path: "grade", operator: "eq" }),
    165,
  );
  assert.equal(
    processData({
      operation: "compare",
      input: 80,
      path: "",
      operator: "gte",
      value: 80,
    }),
    true,
  );
  assert.throws(() =>
    processData({
      operation: "compare",
      input: "75",
      path: "",
      operator: "lt",
      value: 80,
    }),
  );
});
test("semantic output schemas reject invented shapes before downstream actions", () => {
  const schema = {
    type: "object",
    required: ["category"],
    additionalProperties: false,
    properties: { category: { type: "string", enum: ["bug", "question"] } },
  };
  assert.deepEqual(validateProcessingOutput(schema, { category: "bug" }), {
    category: "bug",
  });
  assert.throws(() =>
    validateProcessingOutput(schema, { category: "invented" }),
  );
  assert.throws(() => validateProcessingOutput(schema, {}));
});

test("definitions reject forward mappings and semantic steps without a schema", async () => {
  const { definitionSchema } = await import("../src/lib/workflows/schema");
  const employeeId = "123e4567-e89b-42d3-a456-426614174000";
  const base = {
    name: "Read records",
    employeeId,
    toolkit: "anyapp",
    instruction: "Read records",
    arguments: {},
  };
  const definition = {
    name: "Process records",
    employeeId,
    trigger: "manual",
    steps: [base],
  };
  assert.equal(definitionSchema.safeParse(definition).success, true);
  assert.equal(
    definitionSchema.safeParse({
      ...definition,
      steps: [{ ...base, arguments: { id: { $ref: "steps.0.data.id" } } }],
    }).success,
    false,
  );
  assert.equal(
    definitionSchema.safeParse({
      ...definition,
      steps: [
        {
          ...base,
          processing: { operation: "semantic", input: { $ref: "event" } },
        },
      ],
    }).success,
    false,
  );
});
