import { outputContract } from "./output-schema";
import { toolCapability } from "../tool-capability";
import { validateToolArguments } from "../workflows/tool-contract";
import type { Queries } from "./db";
import type { Json } from "./effects";
import { pathParts, reference, templateParts, type Expr } from "./language";
import {
  PlanSchema,
  type Action,
  type Criterion,
  type Limits,
  type Plan,
  type PlanNode,
} from "./plan";

export type Schema = Record<string, Json>;
export interface CatalogTool {
  description?: string;
  toolkit: string;
  tool: string;
  version: string;
  schema: Schema;
  output_schema: Schema;
  output_shape?: string | null;
  originalOutputSchema?: Schema;
  effect_hints: Json;
  scope: string;
  cost_micros: number;
  concurrency: number;
}
export interface Authority {
  org: string;
  accounts?: { account: string; toolkit: string; label: string }[];
  scopes: string[];
  grants: (Pick<Action, "toolkit" | "tool" | "account" | "version"> & {
    accountLabel?: string;
  })[];
  limits: Limits;
}
export interface Issue {
  path: string;
  rule: string;
  message: string;
}
export async function loadCatalog(db: Queries, org: string) {
  const catalog = await db.query<CatalogTool>(
    `select c.description,c.toolkit,c.tool,c.version,c.schema,c.output_schema,c.output_shape,c.effect_hints,c.scope,
    c.cost_micros,min(coalesce((p.rate_limits->>'concurrency')::int,1)) over(partition by c.org_id,c.toolkit) as concurrency
    from public.rt_tool_catalog c left join public.rt_tool_policy p on (p.org_id,p.catalog_id)=(c.org_id,c.id) where c.org_id=$1`,
    [org],
  );
  return catalog.map((t) =>
    t.output_shape
      ? t
      : {
          ...t,
          originalOutputSchema: t.output_schema,
          output_schema: outputContract(t.output_schema).schema,
        },
  );
}
export function catalogTool(catalog: CatalogTool[], a: Action) {
  return catalog.find(
    (c) =>
      c.toolkit === a.toolkit && c.tool === a.tool && c.version === a.version,
  );
}
export function granted(auth: Authority, a: Action) {
  return auth.grants.some(
    (g) =>
      g.tool === a.tool &&
      g.toolkit === a.toolkit &&
      g.version === a.version &&
      g.account === a.account,
  );
}
export function classification(tool: CatalogTool) {
  const hints = tool.effect_hints;
  const tags = Array.isArray(hints)
    ? hints
    : hints && typeof hints === "object"
      ? hints.tags
      : null;
  return toolCapability({
    slug: tool.tool,
    tags: Array.isArray(tags)
      ? tags.filter((s): s is string => typeof s === "string")
      : [],
  }).effect;
}
export const actionOf = (node: PlanNode) =>
  node.kind === "map"
    ? node.template
    : "action" in node
      ? node.action
      : undefined;

function object(v: unknown): v is Schema {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const array = (items: Schema): Schema => ({ type: "array", items });
const record = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
});
function literalSchema(v: Json): Schema {
  if (Array.isArray(v)) return array(commonShape(v.map(literalSchema)));
  if (object(v))
    return record(
      Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, literalSchema(x)]),
      ),
    );
  return {
    type:
      v === null
        ? "null"
        : typeof v === "number" && Number.isInteger(v)
          ? "integer"
          : typeof v,
  };
}
// A reference into a collection must be valid for every item, including
// heterogeneous literal arrays and branches with different object fields.
function commonShape(shapes: Schema[]): Schema {
  if (shapes.length < 2) return shapes[0] ?? {};
  const types = [
    ...new Set(
      shapes.flatMap((s) => (Array.isArray(s.type) ? s.type : [s.type])),
    ),
  ];
  if (shapes.some((s) => s.type === undefined)) return {};
  if (types.length !== 1) return { type: types as Json[] };
  if (types[0] === "object") {
    const props = shapes[0].properties;
    return record(
      Object.fromEntries(
        Object.keys(object(props) ? props : {})
          .filter((k) => shapes.every((s) => field(s, k) !== undefined))
          .map((k) => [k, commonShape(shapes.map((s) => field(s, k)!))]),
      ),
    );
  }
  if (types[0] === "array")
    return array(
      commonShape(shapes.map((s) => (object(s.items) ? s.items : {}))),
    );
  return { type: types[0]! };
}
function field(s: Schema, k: string): Schema | undefined {
  if (
    object(s.properties) &&
    Object.hasOwn(s.properties, k) &&
    object(s.properties[k])
  )
    return s.properties[k] as Schema;
  return object(s.additionalProperties) ? s.additionalProperties : undefined;
}
function project(
  s: Schema | undefined,
  parts: ReturnType<typeof pathParts>,
): Schema | undefined {
  if (!s || !parts.length) return s;
  const [p, ...rest] = parts,
    child = field(s, p.key);
  if (!p.many) return project(child, rest);
  if (!object(child?.items)) return;
  const nested = project(child.items, rest);
  return nested ? array(nested) : undefined;
}
function compatible(actual: Schema, expected: Schema): boolean {
  if (expected.type === undefined) return true;
  const targets = Array.isArray(expected.type)
    ? expected.type
    : [expected.type];
  const sources = Array.isArray(actual.type) ? actual.type : [actual.type];
  if (
    !sources.every(
      (t) =>
        t !== undefined &&
        (targets.includes(t) ||
          (t === "integer" && targets.includes("number"))),
    )
  )
    return false;
  if (object(expected.items) && object(actual.items))
    return compatible(actual.items, expected.items);
  if (expected.type === "object" && object(expected.properties)) {
    for (const k of Array.isArray(expected.required) ? expected.required : []) {
      if (typeof k === "string" && !field(actual, k)) return false;
    }
    if (object(actual.properties))
      for (const [k, v] of Object.entries(actual.properties)) {
        const target = field(expected, k);
        if (
          (target && object(v) && !compatible(v, target)) ||
          (!target && expected.additionalProperties === false)
        )
          return false;
      }
  }
  return true;
}
export function validatePlan(
  input: unknown,
  catalog: CatalogTool[],
  auth: Authority,
): { plan?: Plan; errors: Issue[] } {
  const errors: Issue[] = [];
  const issue = (path: string, rule: string, message: string) => {
    errors.push({ path, rule, message });
  };
  try {
    const result = PlanSchema.safeParse(input);
    if (!result.success)
      return {
        errors: result.error.issues.map((e) => ({
          path: e.path.join("."),
          rule: "grammar",
          message: e.message,
        })),
      };
    const plan = result.data,
      nodes = new Map(plan.nodes.map((n) => [n.id, n]));
    if (nodes.size !== plan.nodes.length)
      issue("nodes", "duplicate", "Node ids must be unique");
    for (const k of Object.keys(plan.limits) as (keyof Limits)[])
      if (plan.limits[k] > auth.limits[k])
        issue("limits." + k, "limit", "Exceeds authorized limit");
    if (plan.scopes.some((s) => !auth.scopes.includes(s)))
      issue("scopes", "scope", "Unapproved plan scope");
    const order: PlanNode[] = [],
      active = new Set<string>(),
      done = new Set<string>(),
      ancestors = new Map<string, Set<string>>();
    function visit(n: PlanNode): void {
      if (done.has(n.id)) return;
      if (active.has(n.id)) {
        issue(n.id, "cycle", "Dependency cycle");
        return;
      }
      active.add(n.id);
      const deps = new Set<string>();
      for (const id of n.dependsOn) {
        const parent = nodes.get(id);
        if (!parent) {
          issue(n.id + ".dependsOn", "dependency", "Unknown dependency " + id);
          continue;
        }
        visit(parent);
        deps.add(id);
        for (const a of ancestors.get(id) ?? []) deps.add(a);
      }
      active.delete(n.id);
      done.add(n.id);
      ancestors.set(n.id, deps);
      order.push(n);
    }
    plan.nodes.forEach(visit);
    if (errors.length) return { errors };
    const outputs = new Map<string, Schema>();
    let calls = 0,
      writes = 0,
      cost = 0;
    for (const n of order) {
      const prefix = "nodes." + plan.nodes.indexOf(n);
      let item: Schema | undefined;
      function lookup(path: string, allowed = ancestors.get(n.id)!): Schema {
        const [root, ...tail] = pathParts(path);
        const source =
          root.key === "item"
            ? item
            : allowed.has(root.key)
              ? outputs.get(root.key)
              : undefined;
        const resolved = root.many
          ? object(source?.items)
            ? project(source.items, tail)
            : undefined
          : project(source, tail);
        if (!resolved) {
          issue(prefix, "binding", "Unresolved path " + path);
          return {};
        }
        return root.many ? array(resolved) : resolved;
      }
      function valueSchema(v: Json): Schema {
        const b = reference(v);
        if (b?.kind === "ref") return lookup(b.text);
        if (b?.kind === "tpl") {
          for (const part of templateParts(b.text))
            if (
              "path" in part &&
              !compatible(lookup(part.path), {
                type: ["string", "number", "boolean"],
              })
            )
              issue(prefix, "binding_type", "Template needs a scalar");
          return { type: "string" };
        }
        if (Array.isArray(v)) {
          const types = v.map(valueSchema);
          return array(commonShape(types));
        }
        if (object(v))
          return record(
            Object.fromEntries(
              Object.entries(v).map(([k, x]) => [k, valueSchema(x)]),
            ),
          );
        return literalSchema(v);
      }
      function expression(e: Expr): Schema {
        if ("literal" in e) return literalSchema(e.literal);
        if ("path" in e) return lookup(e.path);
        if ("arg" in e) {
          const t = expression(e.arg);
          if (
            e.op === "length" &&
            !compatible(t, { type: ["array", "string"] })
          )
            issue(prefix, "binding_type", "length needs an array or string");
          if (e.op === "not" && !compatible(t, { type: "boolean" }))
            issue(prefix, "binding_type", "not needs a boolean");
          return { type: e.op === "length" ? "integer" : "boolean" };
        }
        if ("args" in e) {
          for (const a of e.args)
            if (!compatible(expression(a), { type: "boolean" }))
              issue(prefix, "binding_type", "Boolean operand required");
        } else {
          const a = expression(e.left),
            b = expression(e.right);
          if (
            e.op === "in"
              ? !compatible(b, { type: "array" })
              : !compatible(a, b) && !compatible(b, a)
          )
            issue(prefix, "binding_type", "Incompatible expression operands");
        }
        return { type: "boolean" };
      }
      // Preserve AJV's constraints on literal fields and object structure.
      // A bound subtree is type-checked against its producer and validated in full at dispatch.
      function partialSchema(v: Json, s: Schema): Schema {
        if (reference(v)) {
          if (!compatible(valueSchema(v), s))
            issue(
              prefix + ".args",
              "binding_type",
              "Binding does not match parameter type",
            );
          return {};
        }
        if (Array.isArray(v) && object(s.items)) {
          const itemSchema = s.items;
          for (const x of v)
            validateToolArguments(
              {
                type: "object",
                properties: { v: partialSchema(x, itemSchema) },
              },
              { v: x },
            );
          return { ...s, items: {} };
        }
        if (object(v) && object(s.properties)) {
          const fields = { ...s.properties };
          for (const [k, x] of Object.entries(v))
            if (object(fields[k]))
              fields[k] = partialSchema(x, fields[k] as Schema);
          return { ...s, properties: fields };
        }
        valueSchema(v);
        return s;
      }
      const action = actionOf(n),
        tool = action && catalogTool(catalog, action);
      let output: Schema = {};
      if ("collection" in n) {
        const c = valueSchema(n.collection);
        if (c.type !== "array")
          issue(prefix + ".collection", "binding_type", "Expected collection");
        item = object(c.items) ? c.items : {};
      }
      if (action) {
        if (!tool) issue(prefix, "catalog", "Missing catalog tool/version");
        if (!granted(auth, action))
          issue(prefix, "grant", "Tool/account is not granted");
        if (tool) {
          if (
            !Number.isSafeInteger(tool.concurrency) ||
            tool.concurrency < 1 ||
            !Number.isSafeInteger(tool.cost_micros) ||
            tool.cost_micros < 0
          )
            issue(prefix, "catalog", "Invalid catalog concurrency or cost");
          const effect = classification(tool);
          if (
            !plan.scopes.includes(tool.scope) ||
            !auth.scopes.includes(tool.scope)
          )
            issue(prefix, "scope", "Missing approved tool scope");
          if (n.kind !== "approval" && effect !== n.effect)
            issue(prefix, "effect", "Catalog classifies tool as " + effect);
          if (n.kind === "paginate" && effect !== "READ")
            issue(prefix, "effect", "Only reads can paginate");
          if (
            n.kind !== "approval" &&
            effect !== "READ" &&
            n.retry.maxAttempts !== 1
          )
            issue(prefix, "retry", "Writes cannot retry automatically");
          try {
            validateToolArguments(
              partialSchema(action.args, tool.schema),
              action.args,
            );
          } catch (error) {
            issue(
              prefix + (n.kind === "map" ? ".template.args" : ".action.args"),
              "schema",
              error instanceof Error
                ? error.message
                : "Arguments violate cached schema",
            );
          }
          if (
            action.resourceKey !== undefined &&
            !compatible(valueSchema(action.resourceKey), {
              type: ["string", "number"],
            })
          )
            issue(prefix, "binding_type", "Invalid resource key");
          const count =
            n.kind === "approval"
              ? 0
              : n.kind === "map"
                ? n.maxItems
                : n.kind === "paginate"
                  ? n.maxPages
                  : 1;
          calls += count * n.retry.maxAttempts;
          writes += effect === "READ" ? 0 : count;
          cost += count * n.retry.maxAttempts * tool.cost_micros;
          output = tool.output_schema;
        }
      } else if (n.effect !== "READ")
        issue(prefix, "effect", "Pure nodes must be READ");
      if (n.timeoutMs > plan.limits.runtimeMs)
        issue(prefix, "limit", "Timeout exceeds runtime limit");
      if (n.kind === "map") {
        if (!compatible(expression(n.identity), { type: ["string", "number"] }))
          issue(prefix, "identity", "Item identity needs a scalar");
        if (Array.isArray(n.collection) && n.collection.length > n.maxItems)
          issue(prefix, "limit", "Map exceeds maxItems");
        output = record({ items: array(output), count: { type: "integer" } });
      } else if (n.kind === "paginate") {
        const collect = project(output, pathParts(n.collect));
        if (
          collect?.type !== "array" ||
          !project(output, pathParts(n.cursorOutput)) ||
          !project(tool?.schema, pathParts(n.cursorInput)) ||
          pathParts(n.cursorInput).some((s) => s.many)
        )
          issue(prefix, "pagination", "Invalid pagination contract");
        output = record({
          items: collect ?? array({}),
          partial: { type: "boolean" },
          count: { type: "integer" },
        });
      } else if (n.kind === "select") output = array(expression(n.value));
      else if (n.kind === "filter") {
        if (expression(n.where).type !== "boolean")
          issue(prefix, "binding_type", "Filter needs a boolean");
        output = array(item ?? {});
      } else if (n.kind === "dedupe" || n.kind === "group") {
        expression(n.key);
        output =
          n.kind === "dedupe"
            ? array(item ?? {})
            : array(record({ key: {}, items: array(item ?? {}) }));
      } else if (n.kind === "aggregate")
        output = record({
          records: { type: "integer" },
          duplicateRows: { type: "integer" },
          totals: array(
            record({
              currency: { type: "string" },
              amount: { type: "string" },
            }),
          ),
        });
      else if (n.kind === "branch") {
        if (expression(n.condition).type !== "boolean")
          issue(prefix, "binding_type", "Branch needs a boolean");
        output = valueSchema(n.then);
        const other = valueSchema(n.otherwise);
        if (!compatible(other, output))
          issue(prefix, "binding_type", "Branch result types differ");
        output = commonShape([output, other]);
      } else if (n.kind === "approval") {
        const target = nodes.get(n.target);
        const targetAction = target && actionOf(target);
        if (!targetAction || !ancestors.get(n.target)?.has(n.id))
          issue(prefix, "approval", "Approval target must depend on this node");
        else if (
          targetAction.tool !== n.action.tool ||
          targetAction.toolkit !== n.action.toolkit ||
          targetAction.account !== n.action.account ||
          targetAction.version !== n.action.version
        )
          issue(
            prefix,
            "approval",
            "Approval action must match the target tool, version and account",
          );
        output = { type: "boolean" };
      } else if (n.kind === "event_input") output = n.outputSchema;
      else if (n.kind === "wait") output = { type: "boolean" };
      else if (n.kind === "llm") {
        valueSchema(n.input);
        output = n.outputSchema;
      }
      outputs.set(n.id, output);
    }
    function criterion(c: Criterion, path: string, allowed: Set<string>) {
      const p =
        "receipt" in c
          ? c.receipt
          : "llm_judge" in c
            ? c.llm_judge.receipt
            : "count" in c
              ? c.count
              : c.path;
      const [root, ...tail] = pathParts(p);
      const shape = outputs.get(root.key);
      const element =
        root.many && object(shape?.items)
          ? project(shape.items, tail)
          : undefined;
      const projected = root.many
        ? element
          ? array(element)
          : undefined
        : project(shape, tail);
      if (!allowed.has(root.key) || !projected)
        issue(path, "criterion", "Unknown criterion path " + p);
      if ("count" in c && projected?.type !== "array")
        issue(path, "criterion", "Count needs a collection");
    }
    for (const n of order)
      for (const c of n.successCriteria ?? [])
        criterion(
          c,
          n.id + ".successCriteria",
          new Set([...ancestors.get(n.id)!, n.id]),
        );
    plan.criteria.forEach((c, i) =>
      criterion(c, "criteria." + i, new Set(nodes.keys())),
    );
    if (
      nodes.size > plan.limits.steps ||
      calls > plan.limits.toolCalls ||
      writes > plan.limits.externalActions ||
      cost > plan.limits.costMicros
    )
      issue("limits", "limit", "Plan worst case exceeds its limits");
    return errors.length ? { errors } : { plan, errors };
  } catch {
    return {
      errors: [
        ...errors,
        {
          path: "plan",
          rule: "grammar",
          message: "Invalid expression, binding or schema",
        },
      ],
    };
  }
}
