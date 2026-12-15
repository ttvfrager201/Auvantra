import { z } from "zod";
import { hash, type Json } from "./effects";

const forbidden = new Set(["__proto__", "constructor", "prototype"]);
export function safeKey(name: string) {
  return !forbidden.has(name);
}
export const nameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_-]{0,95}$/)
  .refine(safeKey);
export type Segment = { key: string; many: boolean };
export function pathParts(path: string): Segment[] {
  if (!path || path.length > 512) throw new Error("Invalid path length");
  return path.split(".").map((part) => {
    const many = part.endsWith("[*]");
    const key = many ? part.slice(0, -3) : part;
    if (!nameSchema.safeParse(key).success)
      throw new Error("Invalid path segment");
    return { key, many };
  });
}
export function readPath(value: Json, path: string): Json | undefined {
  return walkPath(value, pathParts(path));
}
/** Local projection of an already-authorized artifact. Plan bindings retain their original grammar. */
export function readArtifactPath(value: Json, path: string): Json | undefined {
  if (!path) return value;
  if (path.length > 512) throw new Error("Invalid artifact path");
  const parts = path.split(".").map((part) => {
    const bracket = part.indexOf("[");
    if (bracket < 0 || part.endsWith("[*]")) return pathParts(part)[0];
    const key = part.slice(0, bracket),
      digits = part.slice(bracket + 1, -1);
    if (
      !nameSchema.safeParse(key).success ||
      !part.endsWith("]") ||
      !digits.length ||
      [...digits].some((c) => c < "0" || c > "9") ||
      !Number.isSafeInteger(Number(digits))
    )
      throw new Error("Invalid artifact path");
    return { key, many: false, index: Number(digits) };
  });
  return walkPath(value, parts);
}
function walkPath(
  value: Json,
  parts: (Segment & { index?: number })[],
): Json | undefined {
  function walk(current: Json, i: number): Json | undefined {
    if (i === parts.length) return current;
    const { key, many, index } = parts[i];
    if (
      !current ||
      typeof current !== "object" ||
      Array.isArray(current) ||
      !Object.hasOwn(current, key)
    )
      return undefined;
    const next = current[key];
    if (index !== undefined)
      return Array.isArray(next) && index < next.length
        ? walk(next[index], i + 1)
        : undefined;
    if (!many) return walk(next, i + 1);
    if (!Array.isArray(next)) return undefined;
    const projected: Json[] = [];
    for (const item of next) {
      const field = walk(item, i + 1);
      if (field === undefined) return undefined;
      projected.push(field);
    }
    return projected;
  }
  return walk(value, 0);
}
export function templateParts(text: string) {
  const parts: ({ text: string } | { path: string })[] = [];
  for (let i = 0; i < text.length;) {
    const open = text.indexOf("{{", i),
      end = open < 0 ? text.length : open;
    const literal = text.slice(i, end);
    if (literal.includes("}}")) throw new Error("Unmatched template delimiter");
    parts.push({ text: literal });
    if (open < 0) break;
    const close = text.indexOf("}}", open + 2);
    if (close < 0) throw new Error("Unclosed template");
    const path = text.slice(open + 2, close).trim();
    pathParts(path);
    parts.push({ path });
    i = close + 2;
  }
  return parts;
}

export type Context = Record<string, Json>;
export function boundPath(ctx: Context, path: string) {
  pathParts(path);
  return Object.hasOwn(ctx, path) ? ctx[path] : readPath(ctx, path);
}
export function reference(
  value: Json,
): { kind: "ref" | "tpl"; text: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const keys = Object.keys(value);
  if (keys.some((key) => !safeKey(key))) throw new Error("Unsafe object key");
  if (!keys.some((k) => k.startsWith("$"))) return;
  const key = keys[0],
    argument = value[key];
  if (
    keys.length !== 1 ||
    !["$ref", "$tpl"].includes(key) ||
    typeof argument !== "string"
  )
    throw new Error("Invalid binding");
  return { kind: key === "$ref" ? "ref" : "tpl", text: argument };
}
export function bind(value: Json, ctx: Context): Json {
  const binding = reference(value);
  if (binding?.kind === "ref") {
    const result = boundPath(ctx, binding.text);
    if (result === undefined)
      throw new Error("Unresolved binding: " + binding.text);
    return result;
  }
  if (binding?.kind === "tpl")
    return templateParts(binding.text)
      .map((part) => {
        if ("text" in part) return part.text;
        const v = boundPath(ctx, part.path);
        if (
          typeof v !== "string" &&
          typeof v !== "number" &&
          typeof v !== "boolean"
        )
          throw new Error("Template needs a scalar");
        return String(v);
      })
      .join("");
  if (Array.isArray(value)) return value.map((v) => bind(v, ctx));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, bind(v, ctx)]),
    );
  return value;
}
export const comparison = z.enum(["==", "!=", "<", "<=", ">", ">="]);
type Compare = z.infer<typeof comparison>;
export type Expr =
  | { literal: Json }
  | { path: string }
  | { op: "exists" | "length" | "not"; arg: Expr }
  | { op: "and" | "or"; args: Expr[] }
  | { op: Compare | "in"; left: Expr; right: Expr };
export const pathSchema = z.string().refine((p) => {
  try {
    pathParts(p);
    return true;
  } catch {
    return false;
  }
});
export const exprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.union([
    z.strictObject({ literal: z.json() }),
    z.strictObject({ path: pathSchema }),
    z.strictObject({
      op: z.enum(["exists", "length", "not"]),
      arg: exprSchema,
    }),
    z.strictObject({
      op: z.enum(["and", "or"]),
      args: z.array(exprSchema).min(1),
    }),
    z.strictObject({
      op: z.enum([...comparison.options, "in"]),
      left: exprSchema,
      right: exprSchema,
    }),
  ]),
);
export function compare(a: Json, b: Json, op: Compare): boolean {
  if (op === "==" || op === "!=") {
    const equal =
      a === b ||
      (a !== null &&
        b !== null &&
        typeof a === "object" &&
        typeof b === "object" &&
        hash(a) === hash(b));
    return op === "==" ? equal : !equal;
  }
  if (
    !(typeof a === "number" && typeof b === "number") &&
    !(typeof a === "string" && typeof b === "string")
  )
    throw new Error("Comparison needs matching scalar types");
  const order = a === b ? 0 : a < b ? -1 : 1;
  return op === "<"
    ? order < 0
    : op === "<="
      ? order <= 0
      : op === ">"
        ? order > 0
        : order >= 0;
}
export function predicate(expr: Expr, ctx: Context): boolean {
  const value = evaluate(expr, ctx);
  if (typeof value !== "boolean")
    throw new Error("Expected a boolean predicate");
  return value;
}
export function evaluate(expr: Expr, ctx: Context): Json {
  return evaluateParsed(exprSchema.parse(expr), ctx);
}
function evaluateParsed(expr: Expr, ctx: Context): Json {
  if ("literal" in expr) return expr.literal;
  if ("path" in expr) return bind({ $ref: expr.path }, ctx);
  if ("arg" in expr) {
    if (expr.op === "exists" && "path" in expr.arg)
      return boundPath(ctx, expr.arg.path) !== undefined;
    const value = evaluateParsed(expr.arg, ctx);
    if (expr.op === "exists") return value !== null;
    if (expr.op === "not") {
      if (typeof value !== "boolean")
        throw new Error("Expected a boolean predicate");
      return !value;
    }
    if (!Array.isArray(value) && typeof value !== "string")
      throw new Error("Length needs an array or string");
    return value.length;
  }
  if ("args" in expr)
    return expr.op === "and"
      ? expr.args.every((v) => predicate(v, ctx))
      : expr.args.some((v) => predicate(v, ctx));
  const a = evaluateParsed(expr.left, ctx),
    b = evaluateParsed(expr.right, ctx);
  if (expr.op === "in") {
    if (!Array.isArray(b)) throw new Error("Membership needs an array");
    return b.some((item) => compare(item, a, "=="));
  }
  return compare(a, b, expr.op);
}
