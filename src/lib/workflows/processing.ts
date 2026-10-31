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
  switch (processing.operation) {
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
