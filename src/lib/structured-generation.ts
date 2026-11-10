import { z } from "zod";
import type {
  GenerateContentParameters,
  GenerateContentResponseUsageMetadata,
} from "@google/genai";
import type { GeminiClient } from "./gemini-routing";
import { abortable } from "./abort";
import { redactDiagnostic } from "./execution-diagnostic";

/** Repair one invalid model response before returning control to the durable job.
 * This retries generation only; it never executes or replays an external action. */
export async function generateStructured<T extends z.ZodType>({
  client,
  request,
  schema,
  signal,
  beforeAttempt,
  onUsage,
}: {
  client: GeminiClient;
  request: GenerateContentParameters;
  schema: T;
  signal: AbortSignal;
  beforeAttempt?: () => Promise<void> | void;
  onUsage?: (
    usage: GenerateContentResponseUsageMetadata,
    model: string,
  ) => Promise<void> | void;
}): Promise<z.infer<T>> {
  let correction = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    await beforeAttempt?.();
    signal.throwIfAborted();
    const result = await abortable(
      client.models.generateContent({
        ...request,
        config: {
          ...request.config,
          abortSignal: signal,
          ...(correction
            ? {
                systemInstruction: `${request.config?.systemInstruction || ""}\n${correction}`,
              }
            : {}),
        },
      }),
      signal,
    );
    if (result.usageMetadata)
      await onUsage?.(
        result.usageMetadata,
        result.modelVersion || request.model,
      );
    signal.throwIfAborted();
    const reason = result.candidates?.[0]?.finishReason;
    // Blocked content and interrupted generations are not valid action proposals.
    if (reason && reason !== "STOP" && reason !== "MAX_TOKENS")
      throw new Error(
        "The AI could not produce an executable proposal. Review the request and retry.",
      );
    try {
      if (reason === "MAX_TOKENS")
        throw new SyntaxError(
          "Response exceeded its output allowance. Produce a shorter complete JSON object.",
        );
      return schema.parse(JSON.parse(result.text || ""));
    } catch (error) {
      if (
        attempt ||
        !(error instanceof SyntaxError || error instanceof z.ZodError)
      )
        throw error;
      const constraints =
        error instanceof z.ZodError
          ? error.issues
              .slice(0, 10)
              .map(
                (issue) =>
                  `${issue.path.join(".") || "response"}: ${issue.message}`,
              )
              .join("; ")
          : "Return one complete valid JSON object. No Markdown fences or text outside JSON.";
      // Report constraints, not a prior invalid proposal or arbitrary provider data.
      correction = `The previous response failed validation. Regenerate the same bounded decision using the supplied schema. ${redactDiagnostic(constraints).slice(0, 1800)} Do not add actions or invent missing facts.`;
    }
  }
  throw new Error("Structured generation repair budget reached.");
}
