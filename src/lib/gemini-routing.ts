import type { GoogleGenAI, GenerateContentParameters } from "@google/genai";
import { AppError } from "./security";

export type GeminiClient = {
  models: Pick<
    GoogleGenAI["models"],
    "generateContent" | "generateContentStream"
  >;
};
export type GeminiTarget = { client: GeminiClient; model: string };
const modelPattern = /^gemini-[a-z0-9][a-z0-9.-]{0,99}$/;
export function geminiSettings(env: Record<string, string | undefined>) {
  const list = (value?: string) =>
    (value || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  const keys = [
    ...new Set(
      [
        env.GEMINI_API_KEY?.trim(),
        ...list(env.GEMINI_FALLBACK_API_KEYS),
      ].filter((key): key is string => !!key),
    ),
  ];
  const models = [
    ...new Set([
      env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite",
      ...list(env.GEMINI_FALLBACK_MODELS),
    ]),
  ];
  if (!keys.length)
    throw new AppError(
      "Gemini API key is missing. Ask your administrator to configure it.",
      503,
    );
  if (keys.length > 5 || models.length > 5)
    throw new AppError(
      "Configure at most five Gemini API keys and five models, including the primary settings.",
      503,
    );
  if (models.some((model) => !modelPattern.test(model)))
    throw new AppError(
      "Use API model IDs such as gemini-3.1-flash-lite in GEMINI_MODEL and GEMINI_FALLBACK_MODELS.",
      503,
    );
  const timeoutMs = Number(env.GEMINI_REQUEST_TIMEOUT_MS || "12000");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 45000)
    throw new AppError(
      "GEMINI_REQUEST_TIMEOUT_MS must be between 1000 and 45000.",
      503,
    );
  return { keys, models, timeoutMs };
}
export function canFallbackGemini(error: unknown) {
  if (error instanceof AppError) return false;
  const status =
    error && typeof error === "object"
      ? Number((error as { status?: unknown }).status)
      : NaN;
  return (
    [401, 403, 404, 429, 500, 502, 503, 504].includes(status) ||
    (status === 400 &&
      error instanceof Error &&
      /API_KEY_INVALID|API key not valid/i.test(error.message)) ||
    (error instanceof Error &&
      (/timeout|abort/i.test(error.name) ||
        /fetch failed|network error|socket hang up|ECONNRESET/i.test(
          error.message,
        )))
  );
}

/** Per-turn routing: retry model requests, never restart the tool execution loop. */
export function createGeminiFallback(
  targets: GeminiTarget[],
  timeoutMs = 12000,
) {
  if (!targets.length)
    throw new AppError("No Gemini models are configured.", 503);
  let active = targets[0];
  let pinnedModel: string | undefined;
  const failed = new Set<GeminiTarget>();
  function candidates() {
    return [active, ...targets.filter((target) => target !== active)].filter(
      (target) =>
        !failed.has(target) && (!pinnedModel || target.model === pinnedModel),
    );
  }
  function parameters(
    input: GenerateContentParameters,
    target: GeminiTarget,
  ): GenerateContentParameters {
    const { thinkingConfig: _thinking, ...config } = input.config || {};
    return {
      ...input,
      model: target.model,
      config: {
        ...config,
        ...(target.model.startsWith("gemini-2.5-")
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : {}),
        httpOptions: {
          ...config.httpOptions,
          timeout: Math.min(
            config.httpOptions?.timeout || timeoutMs,
            timeoutMs,
          ),
          retryOptions: { attempts: 1 },
        },
      },
    };
  }
  return {
    get model() {
      return active.model;
    },
    client: {
      models: {
        async generateContent(input: GenerateContentParameters) {
          let last: unknown;
          for (const target of candidates()) {
            input.config?.abortSignal?.throwIfAborted();
            try {
              const response = await target.client.models.generateContent(
                parameters(input, target),
              );
              active = target;
              return response;
            } catch (error) {
              input.config?.abortSignal?.throwIfAborted();
              if (!canFallbackGemini(error)) throw error;
              failed.add(target);
              last = error;
            }
          }
          throw (
            last ||
            new AppError(
              "All configured Gemini routes are unavailable. Please retry.",
              503,
            )
          );
        },
        async generateContentStream(input: GenerateContentParameters) {
          async function* stream() {
            let last: unknown;
            for (const target of candidates()) {
              input.config?.abortSignal?.throwIfAborted();
              let delivered = false;
              try {
                const response =
                  await target.client.models.generateContentStream(
                    parameters(input, target),
                  );
                for await (const chunk of response) {
                  input.config?.abortSignal?.throwIfAborted();
                  delivered = true;
                  active = target;
                  pinnedModel = target.model;
                  yield chunk;
                }
                active = target;
                return;
              } catch (error) {
                input.config?.abortSignal?.throwIfAborted();
                if (delivered || !canFallbackGemini(error)) throw error;
                failed.add(target);
                last = error;
              }
            }
            throw (
              last ||
              new AppError(
                "All configured Gemini routes are unavailable. Please retry.",
                503,
              )
            );
          }
          return stream();
        },
      },
    },
  };
}
