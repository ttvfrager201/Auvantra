import { z } from "zod";
const slug = z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/);
export const stepSchema = z.object({
  name: z.string().trim().min(1).max(120),
  employeeId: z.uuid(),
  toolkit: slug,
  tool: slug.optional(),
  instruction: z.string().trim().min(3).max(4000),
  compiled: z
    .object({
      version: z.string().min(1),
      schemaFingerprint: z.string().min(1),
    })
    .optional(),
  arguments: z.record(z.string(), z.unknown()).default({}),
  approval: z.boolean().default(false),
  processing: z
    .object({
      operation: z.enum([
        "map",
        "select",
        "filter",
        "compare",
        "sum",
        "group",
        "deduplicate",
        "count",
        "semantic",
      ]),
      input: z.unknown(),
      path: z.string().max(200).default(""),
      operator: z.enum(["eq", "lt", "lte", "gt", "gte"]).default("eq"),
      value: z
        .union([z.string(), z.number(), z.boolean(), z.null()])
        .optional(),
      outputSchema: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  condition: z
    .object({
      step: z.number().int().min(0),
      path: z.string().max(200),
      equals: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    })
    .optional(),
});
export const scheduleSchema = z.object({
  timezone: z
    .string()
    .refine((v) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }, "Choose a valid IANA timezone")
    .default("UTC"),
  kind: z.enum(["daily", "weekly", "monthly", "interval"]),
  hour: z.number().int().min(0).max(23).default(9),
  minute: z.number().int().min(0).max(59).default(0),
  weekday: z.number().int().min(0).max(6).default(5),
  day: z.number().int().min(1).max(28).default(1),
  minutes: z.number().int().min(5).max(525600).default(60),
});
export const definitionSchema = z
  .object({
    name: z.string().trim().min(3).max(120),
    execution: z.enum(["sequential", "agent"]).default("sequential"),
    approvalMode: z.enum(["manual", "automatic"]).default("manual"),
    authorization: z
      .object({
        confirmed: z.literal(true),
        scopes: z
          .array(
            z.object({
              employeeId: z.uuid(),
              toolkit: slug,
              accountId: z.string().min(1).max(150),
              tools: z.array(slug).min(1).max(20),
              recipients: z
                .array(z.string().min(1).max(320))
                .max(50)
                .default([]),
            }),
          )
          .min(1)
          .max(20),
      })
      .optional(),
    limits: z
      .object({
        steps: z.number().int().min(1).max(40).default(20),
        modelCalls: z.number().int().min(1).max(160).default(80),
        toolCalls: z.number().int().min(1).max(40).default(20),
        runtimeMs: z.number().int().min(1000).max(3600000).default(900000),
        externalActions: z.number().int().min(0).max(40).optional(),
      })
      .prefault({}),
    creationFingerprint: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    completionCriteria: z.array(z.string().min(1).max(500)).max(20).optional(),
    purpose: z.string().max(4000).default(""),
    originalObjective: z.string().max(4000).default(""),
    instructions: z.array(z.string().max(4000)).max(30).default([]),
    accounts: z
      .array(z.object({ toolkit: slug, accountId: z.string().min(1).max(150) }))
      .max(20)
      .default([]),
    employeeId: z.uuid(),
    trigger: z.enum(["manual", "scheduled", "event"]),
    schedule: scheduleSchema.optional(),
    steps: z.array(stepSchema).min(1).max(20),
    retries: z.number().int().min(0).max(5).default(2),
  })
  .superRefine((d, ctx) => {
    if (d.approvalMode === "automatic" && !d.authorization)
      ctx.addIssue({
        code: "custom",
        message: "Confirm scoped authorization before automatic execution",
        path: ["authorization"],
      });
    if (d.trigger === "scheduled" && !d.schedule)
      ctx.addIssue({
        code: "custom",
        message: "A schedule is required",
        path: ["schedule"],
      });
    d.steps.forEach((s, i) => {
      if (s.processing?.operation === "semantic" && !s.processing.outputSchema)
        ctx.addIssue({
          code: "custom",
          message: "Semantic processing requires an output schema",
          path: ["steps", i, "processing", "outputSchema"],
        });
      const validateReferences = (value: unknown): void => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
          value.forEach(validateReferences);
          return;
        }
        const row = value as Record<string, unknown>;
        if (Object.hasOwn(row, "$ref")) {
          const ref = row.$ref;
          const match =
            typeof ref === "string"
              ? /^(event|steps\.(\d+))(?:\.(.*))?$/.exec(ref)
              : null;
          if (
            Object.keys(row).length !== 1 ||
            !match ||
            (match[2] !== undefined && Number(match[2]) >= i) ||
            match[3]
              ?.split(".")
              .some((k) =>
                ["__proto__", "prototype", "constructor"].includes(k),
              )
          )
            ctx.addIssue({
              code: "custom",
              message:
                "Data references must target event data or an earlier step",
              path: ["steps", i],
            });
          return;
        }
        Object.values(row).forEach(validateReferences);
      };
      validateReferences(s.arguments);
      if (s.processing) validateReferences(s.processing.input);
      if (s.condition && s.condition.step >= i)
        ctx.addIssue({
          code: "custom",
          message: "Conditions must reference an earlier step",
          path: ["steps", i],
        });
    });
  });
export type Definition = z.infer<typeof definitionSchema>;
export type Step = Definition["steps"][number];
export type Schedule = z.infer<typeof scheduleSchema>;
export type Action = {
  batch?: {
    contract: import("../batch/capabilities").BatchContract;
    itemCount: number;
    jobId: string;
    jobVersion: number;
  };
  recovery?: import("../recovery-context").RecoveryHint;
  schemaFingerprint?: string;
  sources?: {
    position?: number;
    integration: string;
    accountId: string;
    resourceId: string;
    data: Record<string, unknown>;
  }[];
  tool: string;
  version: string;
  toolkit: string;
  accountId: string;
  args: Record<string, unknown>;
  write: boolean;
  approval: boolean;
};
export function nextSchedule(schedule: Schedule, after: number): number {
  if (schedule.kind === "interval") return after + schedule.minutes * 60000;
  // Search UTC instants against local calendar fields: DST gaps are skipped and
  // repeated local minutes resolve to their first occurrence on that local day.
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: schedule.timezone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let previousDay = "";
  // Include the previous local day to remember the first occurrence of a fold.
  const searchStart = Math.floor((after - 86400000) / 60000) * 60000;
  for (let t = searchStart; t <= after + 370 * 86400000; t += 60000) {
    const p = Object.fromEntries(
      formatter.formatToParts(t).map((x) => [x.type, x.value]),
    );
    if (+p.hour !== schedule.hour || +p.minute !== schedule.minute) continue;
    const day = `${p.year}-${p.month}-${p.day}`;
    if (previousDay === day) continue;
    previousDay = day;
    if (t <= after) continue;
    if (
      schedule.kind === "weekly" &&
      weekdays.indexOf(p.weekday) !== schedule.weekday
    )
      continue;
    if (schedule.kind === "monthly" && +p.day !== schedule.day) continue;
    return t;
  }
  throw new Error("No valid scheduled occurrence found");
}
export function field(value: unknown, path: string): unknown {
  return path
    .split(".")
    .filter(Boolean)
    .reduce<unknown>(
      (v, k) =>
        v && typeof v === "object" && Object.hasOwn(v, k)
          ? (v as Record<string, unknown>)[k]
          : undefined,
      value,
    );
}
