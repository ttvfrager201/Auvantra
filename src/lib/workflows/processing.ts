import { stableToolKey } from "../chat-tool-cache";
import { z } from "zod";
import { field, type Step } from "./schema";

export function compare(
  left: unknown,
  operator: string,
  right: unknown,
): boolean {
  if (operator === "eq") return left === right;
  if (
    typeof left !== "number" ||
    !Number.isFinite(left) ||
    typeof right !== "number" ||
    !Number.isFinite(right)
  )
    throw new Error("Numeric comparisons require finite numbers.");
  switch (operator) {
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    default:
      throw new Error("Unsupported comparison.");
  }
}
export function processData(
  processing: NonNullable<Step["processing"]>,
): unknown {
  const { input, path, operator, value } = processing;
  if (Array.isArray(input) && input.length > 10000)
    throw new Error(
      "Processing exceeds 10,000 records. Select a bounded page first.",
    );
  switch (processing.operation) {
    case "count": {
      if (!Array.isArray(input))
        throw new Error("Counting requires a record array.");
      return input.length;
    }
    case "deduplicate": {
      if (!Array.isArray(input))
        throw new Error("Deduplication requires a record array.");
      const seen = new Set<string>();
      return input.filter((item) => {
        const key = path ? field(item, path) : item;
        if (key === undefined)
          throw new Error("Missing source data for deduplication.");
        const id = stableToolKey(key);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }
    case "group": {
      if (!Array.isArray(input) || !path)
        throw new Error("Grouping requires a record array and field path.");
      const groups = new Map<string, { key: unknown; records: unknown[] }>();
      for (const item of input) {
        const key = field(item, path);
        if (key === undefined)
          throw new Error("Missing source data for grouping.");
        const id = stableToolKey(key);
        const group = groups.get(id) || { key, records: [] };
        group.records.push(item);
        groups.set(id, group);
      }
      return [...groups.values()];
    }
    case "map": {
      if (!Array.isArray(input) || !path)
        throw new Error("Mapping requires a record array and a field path.");
      return input.map((item) => {
        const selected = field(item, path);
        if (selected === undefined)
          throw new Error("Missing field in source collection.");
        return selected;
      });
    }
    case "select": {
      const selected = path ? field(input, path) : input;
      if (selected === undefined)
        throw new Error("Missing source data for selection.");
      return selected;
    }
    case "compare":
      return compare(path ? field(input, path) : input, operator, value);
    case "filter":
      if (!Array.isArray(input))
        throw new Error("Filtering requires a record array.");
      return input.filter((item) =>
        compare(path ? field(item, path) : item, operator, value),
      );
    case "sum": {
      if (!Array.isArray(input))
        throw new Error("Summation requires a record array.");
      const values = input.map((item) => (path ? field(item, path) : item));
      if (!values.every((v) => typeof v === "number" && Number.isFinite(v)))
        throw new Error("Summation requires finite numbers in every record.");
      const total = (values as number[]).reduce((a, b) => a + b, 0);
      if (!Number.isFinite(total))
        throw new Error("Sum exceeds the supported numeric range.");
      return total;
    }
    default:
      throw new Error(
        "Semantic processing requires the configured Gemini service.",
      );
  }
}
export function validateProcessingOutput(
  schema: Record<string, unknown>,
  value: unknown,
) {
  // Validate the original value, preserving the exact model output for downstream steps.
  const validator = z.fromJSONSchema(
    schema as Parameters<typeof z.fromJSONSchema>[0],
  );
  validator.parse(value);
  return value;
}
