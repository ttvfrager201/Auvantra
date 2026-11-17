import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
const options = { strict: false, allErrors: true, validateFormats: true };
const draft7 = addFormats(new Ajv(options));
const draft2020 = addFormats(new Ajv2020(options));

/** Output validation does not authorize retrying an external operation. */
export function validateToolOutput(schema: unknown, data: unknown) {
  if (!schema || typeof schema !== "object" || !Object.keys(schema).length)
    return;
  const engine = String(
    (schema as { $schema?: string }).$schema || "",
  ).includes("2020-12")
    ? draft2020
    : draft7;
  try {
    const validator = engine.compile(schema);
    if (validator(data)) return;
    if (data && typeof data === "object") {
      const rec = data as Record<string, unknown>;
      if (rec.response_data && validator(rec.response_data)) return;
      if (rec.data && validator(rec.data)) return;
      if (validator({ response_data: data })) return;
    }
    throw new Error(
      "Provider response did not match its declared output schema.",
    );
  } finally {
    engine.removeSchema(schema);
  }
}

/** Validate without coercing, stripping, or silently adding unreviewed arguments. */
export function validateToolArguments(
  schema: unknown,
  args: Record<string, unknown>,
) {
  if (!schema || typeof schema !== "object")
    throw new Error(
      "The app did not provide an input schema. This action cannot be prepared safely.",
    );
  const contract = schema as {
    properties?: Record<string, unknown>;
    additionalProperties?: unknown;
    patternProperties?: Record<string, unknown>;
  };
  if (
    contract.properties &&
    contract.additionalProperties !== true &&
    !(
      contract.additionalProperties &&
      typeof contract.additionalProperties === "object"
    )
  ) {
    const extra = Object.keys(args).filter(
      (key) =>
        !Object.hasOwn(contract.properties!, key) &&
        !Object.keys(contract.patternProperties || {}).some((pattern) =>
          new RegExp(pattern).test(key),
        ),
    );
    if (extra.length)
      throw new Error(
        "The proposed action has invalid app inputs (unrecognized): " +
        extra.join(", ") +
        ". Use the app's actual parameter names.",
      );
  }
  try {
    const dialect = (schema as { $schema?: string }).$schema || "";
    const engine = dialect.includes("2020-12") ? draft2020 : draft7;
    // Compile per call: provider-controlled schemas must not grow a global cache forever.
    const validator = engine.compile(schema);
    try {
      if (!validator(args))
        throw new Error(
          "The proposed action has invalid app inputs: " +
          (validator.errors || [])
            .slice(0, 12)
            .map(
              (issue) =>
                `${issue.instancePath || "arguments"} ${issue.message} ${JSON.stringify(issue.params)}`,
            )
            .join("; ") +
          ". Correct these constraints using the selected schema.",
        );
    } finally {
      engine.removeSchema(schema);
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("The proposed action")
    )
      throw error;
    throw new Error(
      "The app's input schema could not be validated. This action needs developer review.",
    );
  }
}

/** Never infer success from truthy data, message IDs, or a provider log ID. */
export function confirmedToolResult(result: {
  successful?: unknown;
  error?: unknown;
  data?: unknown;
}) {
  if (!result || typeof result !== "object" || Array.isArray(result))
    return false;
  if (result.successful !== true || result.error) return false;
  const hasFailure = (value: unknown, depth = 0): boolean => {
    if (depth > 8) return false;
    if (
      typeof value === "string" &&
      value.length <= 32000 &&
      /^[\[{]/.test(value.trim())
    ) {
      try {
        return hasFailure(JSON.parse(value), depth + 1);
      } catch {
        return true;
      }
    }
    if (Array.isArray(value))
      return value.some((item) => hasFailure(item, depth + 1));
    if (
      depth > 8 ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value)
    )
      return false;
    const record = value as Record<string, unknown>;
    if (
      record.successful === false ||
      record.success === false ||
      record.error ||
      (Array.isArray(record.errors) && record.errors.length > 0) ||
      (typeof record.statusCode === "number" && record.statusCode >= 400)
    )
      return true;
    return ["data", "result", "response", "results", "responses"].some((key) =>
      hasFailure(record[key], depth + 1),
    );
  };
  if (hasFailure(result.data)) return false;
  return true;
}

export function toolFailureMessage(
  result: { error?: unknown; data?: unknown },
  app: string,
) {
  const data =
    result.data && typeof result.data === "object"
      ? (result.data as Record<string, unknown>)
      : {};
  const detail =
    JSON.stringify({
      error: result.error,
      providerError: data.error,
      message: data.message,
      code: data.code,
      status: data.status,
      statusCode: data.statusCode,
    }) || "";
  // Only explain causes that the provider actually reported; never display raw payloads.
  if (
    /invalid_grant|token.expired|unauthorized|authentication.required|\b401\b/i.test(
      detail,
    )
  )
    return `The connected ${app} account could not be accessed. Reconnect it and retry.`;
  if (/insufficient.*scope|missing.*scope/i.test(detail))
    return `${app} denied this action due to missing OAuth scopes. Reconnect ${app} with the required scopes.`;
  if (
    /not associated with.*organization|invalid.*organization|organization.*(?:not found|does not exist)|6041/i.test(
      detail,
    )
  )
    return `The connected ${app} account is not associated with the requested organization. The organization has been invalidated.`;
  if (/insufficient.*permission|permission\.denied|\b403\b/i.test(detail))
    return `${app} denied permission for this action. Review the connected account permissions.`;
  if (/rate.limit|too.many.requests|\b429\b/i.test(detail))
    return `${app} is temporarily rate-limited. Read actions can retry when capacity is available.`;
  return `${app} did not confirm successful execution. Inspect the provider receipt before retrying.`;
}
