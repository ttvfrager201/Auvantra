import { z } from "zod";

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
  let validator: z.ZodType;
  try {
    validator = z.fromJSONSchema(
      schema as Parameters<typeof z.fromJSONSchema>[0],
    );
  } catch {
    throw new Error(
      "The app's input schema could not be validated. This action needs developer review.",
    );
  }
  const result = validator.safeParse(args);
  if (!result.success)
    throw new Error(
      "The proposed action is missing or has invalid app inputs: " +
        result.error.issues
          .map((i) => i.path.join(".") || "arguments")
          .join(", "),
    );
}

/** Never infer success from truthy data, message IDs, or a provider log ID. */
export function confirmedToolResult(result: {
  successful?: unknown;
  error?: unknown;
  data?: unknown;
}) {
  if (result.successful !== true || result.error) return false;
  const data = result.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const record = data as Record<string, unknown>;
    if (record.successful === false || record.success === false || record.error)
      return false;
  }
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
  if (
    /insufficient.*(permission|scope)|permission.denied|\b403\b/i.test(detail)
  )
    return `${app} denied permission for this action. Review the connected account permissions.`;
  if (/rate.limit|too.many.requests|\b429\b/i.test(detail))
    return `${app} is temporarily rate-limited. Read actions can retry when capacity is available.`;
  return `${app} did not confirm successful execution. Inspect the provider receipt before retrying.`;
}
