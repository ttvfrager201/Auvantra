import { definitionSchema, type Definition } from "../../workflows/schema";
import { schemaFingerprint } from "../../procedure-memory";
import { type Json } from "../effects";
import type { Plan, PlanNode } from "../plan";
import { classification, type Authority, type CatalogTool } from "../validator";
import { compile, type Spec, type Trigger } from "./compiler";
function bindings(v: Json): Json {
  if (Array.isArray(v)) return v.map(bindings);
  if (!v || typeof v !== "object") return v;
  if (typeof v.$ref === "string") {
    const [source, index, ...path] = v.$ref.split(".");
    if (source !== "steps" || !Number.isInteger(Number(index)))
      throw new Error("Legacy reference requires review");
    // Legacy step data is stored under output.data. Retain only unambiguous data paths.
    if (path.shift() !== "data")
      throw new Error("Legacy receipt metadata needs review");
    return { $ref: ["step" + index, ...path].join(".") };
  }
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, bindings(x)]),
  );
}
export function fromDefinition(
  raw: unknown,
  catalog: CatalogTool[],
  auth: Authority,
  event?: Trigger,
): Spec {
  const d = definitionSchema.parse(raw);
  if (
    d.execution === "agent" ||
    d.completionCriteria?.length ||
    d.approvalMode === "automatic" ||
    d.instructions.length
  )
    throw new Error(
      "Agent or textual completion criteria require recompilation",
    );
  const trigger: Trigger =
    d.trigger === "scheduled"
      ? { kind: "schedule", schedule: d.schedule! }
      : d.trigger === "manual"
        ? { kind: "manual" }
        : (event ??
          (() => {
            throw new Error("Missing bound event source");
          })());
  const scopes = new Set<string>();
  const limits = { ...auth.limits };
  for (const k of [
    "steps",
    "toolCalls",
    "runtimeMs",
    "externalActions",
  ] as const)
    limits[k] = Math.min(limits[k], d.limits[k] ?? limits[k]);
  const nodes: PlanNode[] = d.steps.map((s, i) => {
    if (!s.tool || s.processing || s.condition || s.employeeId !== d.employeeId)
      throw new Error("Step requires recompilation");
    const candidates = catalog.filter(
      (t) =>
        t.toolkit === s.toolkit &&
        t.tool === s.tool &&
        (!s.compiled || t.version === s.compiled.version),
    );
    const accounts = d.accounts.filter((a) => a.toolkit === s.toolkit);
    if (candidates.length !== 1 || accounts.length !== 1)
      throw new Error("Ambiguous version or account");
    const t = candidates[0];
    if (
      s.compiled &&
      s.compiled.schemaFingerprint !== schemaFingerprint(t.schema)
    )
      throw new Error("Changed tool schema");
    scopes.add(t.scope);
    const effect = classification(t);
    if (s.approval && effect === "READ")
      throw new Error("Explicit read approval requires recompilation");
    return {
      id: "step" + i,
      kind: "call",
      effect,
      dependsOn: i ? ["step" + (i - 1)] : [],
      retry: {
        maxAttempts: effect === "READ" ? Math.min(3, 1 + d.retries) : 1,
      },
      timeoutMs: Math.min(30000, limits.runtimeMs),
      action: {
        tool: t.tool,
        toolkit: t.toolkit,
        version: t.version,
        account: accounts[0].accountId,
        args: bindings(s.arguments as Json) as Record<string, Json>,
      },
    };
  });
  const plan: Plan = {
    objective: d.originalObjective || d.purpose || d.name,
    nodes,
    criteria: nodes.map((n) => ({ receipt: n.id, successful: true })),
    risk: "medium",
    scopes: [...scopes],
    limits,
  };
  return compile(d.name, plan, trigger, catalog, auth, d as Json);
}
export function cardDefinition(spec: Spec, agent: string): Definition {
  if (spec.legacy) return definitionSchema.parse(spec.legacy);
  const accounts = new Map<string, { toolkit: string; accountId: string }>();
  const steps = spec.plan.nodes.map((n) => {
    const a =
      n.kind === "map" ? n.template : "action" in n ? n.action : undefined;
    if (a)
      accounts.set(JSON.stringify([a.toolkit, a.account]), {
        toolkit: a.toolkit,
        accountId: a.account,
      });
    return {
      name: n.id,
      employeeId: agent,
      toolkit: a?.toolkit ?? "runtime",
      tool: a?.tool,
      instruction: spec.plan.objective,
      arguments: a?.args ?? {},
      approval: n.effect !== "READ",
    };
  });
  return {
    name: spec.name,
    employeeId: agent,
    steps,
    execution: "sequential",
    approvalMode: "manual",
    accounts: [...accounts.values()],
    retries: 0,
    limits: {
      ...spec.plan.limits,
      modelCalls: Math.max(
        1,
        spec.plan.nodes.filter((n) => n.kind === "llm").length,
      ),
    },
    purpose: spec.plan.objective,
    originalObjective: spec.plan.objective,
    instructions: [],
    trigger: spec.trigger.kind === "schedule" ? "scheduled" : spec.trigger.kind,
    ...(spec.trigger.kind === "schedule"
      ? { schedule: spec.trigger.schedule }
      : {}),
  };
}
