import { z } from "zod";
import { comparison, exprSchema, nameSchema, pathSchema } from "./language";

const positive = z.number().int().positive().safe();
const quantity = z.number().int().nonnegative().safe();
const receipt = z.strictObject({
  receipt: nameSchema,
  successful: z.literal(true),
});
export const CriterionSchema = z.union([
  receipt,
  z.strictObject({ count: pathSchema, op: comparison, value: quantity }),
  z.strictObject({ path: pathSchema, equals: z.json() }),
  z.strictObject({
    path: pathSchema,
    op: comparison,
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  z.strictObject({ llm_judge: receipt }),
]);
export type Criterion = z.infer<typeof CriterionSchema>;
export const LimitsSchema = z.strictObject({
  steps: positive,
  toolCalls: quantity,
  externalActions: quantity,
  runtimeMs: positive,
  costMicros: quantity,
  parallelism: positive,
});
export type Limits = z.infer<typeof LimitsSchema>;
const common = {
  id: nameSchema.refine((x) => x !== "item"),
  dependsOn: z.array(nameSchema),
  effect: z.enum(["READ", "WRITE", "UNKNOWN"]),
  retry: z.strictObject({ maxAttempts: positive.max(3) }),
  timeoutMs: positive.max(2147483647),
  successCriteria: z.array(CriterionSchema).optional(),
};
export const ActionSchema = z.strictObject({
  toolkit: nameSchema,
  tool: nameSchema,
  version: z.string().min(1),
  account: z.string().min(1),
  args: z.record(z.string(), z.json()),
  resourceKey: z.json().optional(),
  independent: z.boolean().optional(),
});
export type Action = z.infer<typeof ActionSchema>;
export const NodeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("event_input"),
    outputSchema: z.record(z.string(), z.json()),
  }),
  z.strictObject({ ...common, kind: z.literal("call"), action: ActionSchema }),
  z.strictObject({
    ...common,
    kind: z.literal("map"),
    collection: z.json(),
    template: ActionSchema,
    identity: exprSchema,
    concurrency: positive,
    maxItems: positive,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("paginate"),
    action: ActionSchema,
    cursorInput: pathSchema,
    cursorOutput: pathSchema,
    collect: pathSchema,
    maxPages: positive,
    maxItems: positive,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("select"),
    collection: z.json(),
    value: exprSchema,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("filter"),
    collection: z.json(),
    where: exprSchema,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("group"),
    collection: z.json(),
    key: exprSchema,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("dedupe"),
    collection: z.json(),
    key: exprSchema,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("aggregate"),
    collection: z.json(),
    idField: nameSchema,
    amountField: nameSchema,
    currencyField: nameSchema,
  }),
  z.strictObject({
    ...common,
    kind: z.literal("branch"),
    condition: exprSchema,
    then: z.json(),
    otherwise: z.json(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("approval"),
    target: nameSchema,
    action: ActionSchema,
  }),
  z
    .strictObject({
      ...common,
      kind: z.literal("wait"),
      until: z.iso.datetime().optional(),
      event: nameSchema.optional(),
    })
    .refine(
      (n) => (n.until === undefined) !== (n.event === undefined),
      "Choose a timer or an event",
    ),
  z.strictObject({
    ...common,
    kind: z.literal("llm"),
    input: z.json(),
    outputSchema: z.record(z.string(), z.json()),
    tier: z.enum(["haiku", "sonnet"]),
    purpose: z
      .enum([
        "conversation",
        "tools",
        "extract",
        "classify",
        "summarize",
        "repair",
        "planning",
        "compile",
        "ambiguous",
        "recovery",
      ])
      .optional(),
    optional: z.boolean().optional(),
  }),
]);
export type PlanNode = z.infer<typeof NodeSchema>;
export const PlanSchema = z.strictObject({
  objective: z.string().min(1),
  nodes: z.array(NodeSchema).min(1).max(1000),
  criteria: z.array(CriterionSchema).min(1),
  limits: LimitsSchema,
  risk: z.enum(["low", "medium", "high"]),
  scopes: z.array(z.string().min(1)),
});
export type Plan = z.infer<typeof PlanSchema>;
