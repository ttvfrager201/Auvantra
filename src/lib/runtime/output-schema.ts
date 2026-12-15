import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020";
import type { Json } from "./effects";
import addFormats from "ajv-formats";

type Schema = Record<string, Json>;
const object = (v: unknown): v is Schema =>
  !!v && typeof v === "object" && !Array.isArray(v);

const draft7 = addFormats(new Ajv({ strict: false })),
  draft2020 = addFormats(new Ajv2020({ strict: false }));
const schemaMaps = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
]);
const subschemas = new Set([
  "items",
  "prefixItems",
  "additionalItems",
  "additionalProperties",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "allOf",
  "anyOf",
  "oneOf",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
/** Resolve document-local pointers only. Fail closed if a contract cannot be represented. */
export function outputContract(raw: unknown): {
  shape: "envelope" | "data-only" | "none" | "unparseable";
  schema: Schema;
} {
  if (raw == null || (object(raw) && !Object.keys(raw).length))
    return { shape: "none", schema: {} };
  try {
    if (typeof raw === "boolean")
      return { shape: "data-only", schema: raw ? {} : { not: {} } };
    if (!object(raw)) throw new Error();
    const engine = String(raw.$schema ?? "").includes("2020-12")
      ? draft2020
      : draft7;
    if (!engine.validateSchema(raw)) throw new Error();
    let visits = 0;
    const active = new Map<string, string>(),
      recursive: Schema = {};
    let index = 0;
    function resolve(v: Json, depth = 0): Json {
      if (++visits > 40000 || depth > 70) throw new Error();
      if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1));
      if (!object(v)) return v;
      const copy: Schema = Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => !["$ref", "definitions", "$defs", "$id"].includes(k))
          .map(([k, x]) => {
            if (schemaMaps.has(k) && object(x))
              return [
                k,
                Object.fromEntries(
                  Object.entries(x).map(([name, sub]) => [
                    name,
                    resolve(sub, depth + 1),
                  ]),
                ),
              ];
            return [k, subschemas.has(k) ? resolve(x, depth + 1) : x];
          }),
      );
      if (!Object.hasOwn(v, "$ref")) return copy;
      const ref = v.$ref;
      if (typeof ref !== "string" || (ref !== "#" && !ref.startsWith("#/")))
        throw new Error();
      const prev = active.get(ref);
      let sub: Json;
      if (prev) {
        recursive[prev] = {};
        sub = { $ref: "#/definitions/" + prev };
      } else {
        let target: unknown = raw;
        for (const key of decodeURIComponent(ref.slice(1))
          .split("/")
          .slice(1)
          .map((x) => x.replaceAll("~1", "/").replaceAll("~0", "~"))) {
          if (
            (!object(target) && !Array.isArray(target)) ||
            !Object.hasOwn(target, key)
          )
            throw new Error();
          target = (target as Schema)[key];
        }
        if (!object(target) && typeof target !== "boolean") throw new Error();
        const name = "local" + index++;
        active.set(ref, name);
        sub = resolve(target, depth + 1);
        active.delete(ref);
        if (Object.hasOwn(recursive, name)) recursive[name] = sub;
      }
      const assertions = Object.keys(copy).filter(
        (k) =>
          !["$schema", "title", "description", "default", "examples"].includes(
            k,
          ),
      );
      if (!assertions.length && object(sub)) return { ...copy, ...sub };
      return Object.keys(copy).length ? { allOf: [sub, copy] } : sub;
    }
    const root = resolve(raw);
    if (!object(root)) throw new Error();
    const p = root.properties;
    const envelope =
      object(p) &&
      Object.hasOwn(p, "data") &&
      object(p.successful) &&
      Array.isArray(root.required) &&
      root.required.includes("data") &&
      root.required.includes("successful");
    const sub = envelope ? p.data : root;
    return {
      shape: envelope ? "envelope" : "data-only",
      schema: {
        ...(typeof root.$schema === "string" ? { $schema: root.$schema } : {}),
        ...(object(sub) ? sub : sub === false ? { not: {} } : {}),
        ...(Object.keys(recursive).length ? { definitions: recursive } : {}),
      },
    };
  } catch {
    return { shape: "unparseable", schema: { not: {} } };
  }
}

export class PayloadMismatch extends Error {}

export function validatePayload(schema: unknown, data: Json): Json {
  if (!object(schema) || !Object.keys(schema).length) return data;
  const engine = String(schema.$schema ?? "").includes("2020-12")
    ? draft2020
    : draft7;
  try {
    const check = engine.compile(schema);
    if (check(data)) return data;
    const violated = check.errors?.[0]?.keyword;
    const rule =
      violated &&
      [
        "type",
        "required",
        "enum",
        "const",
        "format",
        "additionalProperties",
        "items",
        "anyOf",
        "oneOf",
        "allOf",
        "minimum",
        "maximum",
        "pattern",
      ].includes(violated)
        ? violated
        : "shape";
    // Some providers nest the payload one level deeper. Keep the declared shape for bindings.
    if (object(data)) {
      for (const key of ["response_data", "data"]) {
        if (Object.hasOwn(data, key) && check(data[key])) return data[key];
      }
    }
    const props = schema.properties;
    if (
      object(props) &&
      Object.hasOwn(props, "response_data") &&
      check({ response_data: data })
    )
      return { response_data: data };
    if (
      object(props) &&
      props.successful &&
      props.data &&
      check({ data, successful: true })
    )
      return data;
    throw new PayloadMismatch(
      "Confirmed payload did not match the declared " + rule + " constraint.",
    );
  } finally {
    engine.removeSchema(schema);
  }
}
