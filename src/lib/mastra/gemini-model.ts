import type {
  LanguageModelV2,
  LanguageModelV2CallOptions,
  LanguageModelV2Content,
  LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import type { Content, Part, ModelUsage } from "../model-protocol";
import type { ModelClient } from "../model-protocol";
import { executionDiagnostic } from "../execution-diagnostic";

function cleanJsonSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const cloned = structuredClone(schema) as Record<string, unknown>;
  delete cloned.$schema;
  delete cloned.$defs;
  delete cloned.definitions;
  if (cloned.properties && typeof cloned.properties === "object") {
    const props = cloned.properties as Record<string, unknown>;
    for (const [key, val] of Object.entries(props)) {
      if (val && typeof val === "object") {
        props[key] = cleanJsonSchemaForGemini(val);
      }
    }
  }
  return cloned;
}

/** Mastra model protocol backed exclusively by the application's managed Gemini client.
 * No API key, provider registry, or second retry/quota layer is used here. */
export function managedGeminiModel(options: {
  client: ModelClient;
  model: string;
  advanced?: () => boolean;
  signal: AbortSignal;
  before: (contents: Content[]) => Promise<void>;
  failed: () => Promise<void>;
  used: (usage: ModelUsage, model: string) => Promise<void>;
}): LanguageModelV2 {
  const generate = async (input: LanguageModelV2CallOptions) => {
    const contents: Content[] = [];
    const instructions: string[] = [];
    for (const message of input.prompt) {
      if (message.role === "system") {
        instructions.push(message.content);
        continue;
      }
      const parts: Part[] = message.content.map((part): Part => {
        if (part.type === "text") return { text: part.text };
        if (part.type === "tool-call") {
          let args: Record<string, unknown> = {};
          if (typeof part.input === "string") {
            try {
              args = JSON.parse(part.input);
            } catch {
              args = {};
            }
          } else if (
            part.input &&
            typeof part.input === "object" &&
            !Array.isArray(part.input)
          ) {
            args = part.input as Record<string, unknown>;
          }
          return {
            functionCall: {
              ...(part.toolCallId ? { id: part.toolCallId } : {}),
              name: part.toolName,
              args,
            },
          };
        }
        if (part.type === "tool-result") {
          const rawOutput =
            (part.output as { value?: unknown })?.value ?? part.output;
          let response: Record<string, unknown>;
          if (
            typeof rawOutput === "object" &&
            rawOutput !== null &&
            !Array.isArray(rawOutput)
          ) {
            response = rawOutput as Record<string, unknown>;
          } else {
            response = { result: rawOutput };
          }
          return {
            functionResponse: {
              ...(part.toolCallId ? { id: part.toolCallId } : {}),
              name: part.toolName,
              response,
            },
          };
        }
        throw new Error(
          "This development agent supports text and tool evidence only.",
        );
      });
      const role = message.role === "assistant" ? "model" : "user";
      const lastContent = contents[contents.length - 1];
      if (lastContent && lastContent.role === role) {
        if (!lastContent.parts) {
          lastContent.parts = [];
        }
        lastContent.parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }
    const signal = AbortSignal.any([
      options.signal,
      ...(input.abortSignal ? [input.abortSignal] : []),
    ]);
    signal.throwIfAborted();
    await options.before(contents);
    let response;
    try {
      response = await options.client.models.generateContent({
        model:
          options.advanced?.() && options.client.advancedModel
            ? options.client.advancedModel
            : options.model,
        contents,
        config: {
          systemInstruction: instructions.join("\n"),
          abortSignal: signal,
          maxOutputTokens: Math.min(input.maxOutputTokens || 2048, 4096),
          ...(input.tools?.length
            ? {
                tools: [
                  {
                    functionDeclarations: input.tools.map((tool) => {
                      if (tool.type !== "function")
                        throw new Error("Provider-owned tools are disabled.");
                      return {
                        name: tool.name,
                        description: tool.description,
                        parametersJsonSchema: cleanJsonSchemaForGemini(
                          tool.inputSchema,
                        ),
                      };
                    }),
                  },
                ],
              }
            : {}),
        },
      });
    } catch (error) {
      await options.failed();
      signal.throwIfAborted();
      const diagnostic = executionDiagnostic(error);
      throw new Error(
        `Gemini request failed (${diagnostic.kind}). ${diagnostic.retryable ? "Provider recovery attempts were exhausted; retry later." : "Check the configured model and access permissions."}`,
      );
    }
    await options.used(
      response.usageMetadata || {},
      response.modelVersion || options.model,
    );
    const finish = response.candidates?.[0]?.finishReason;
    if (finish && !["STOP", "MAX_TOKENS"].includes(finish))
      throw new Error("The provider did not confirm a complete proposal.");
    const truncated = finish === "MAX_TOKENS";
    if (truncated)
      throw new Error(
        "Gemini returned a truncated proposal; no tools from that proposal were executed.",
      );
    const content: LanguageModelV2Content[] = [];
    for (const part of response.candidates?.[0]?.content?.parts || []) {
      if (part.text && !part.thought)
        content.push({ type: "text", text: part.text });
      if (part.functionCall)
        content.push({
          type: "tool-call",
          toolCallId: part.functionCall.id || crypto.randomUUID(),
          toolName: part.functionCall.name!,
          input: JSON.stringify(part.functionCall.args || {}),
        });
    }
    if (!content.length)
      throw new Error(
        "Gemini returned no usable text or tool proposal. No action was confirmed.",
      );
    return {
      content,
      finishReason: content.some((p) => p.type === "tool-call")
        ? ("tool-calls" as const)
        : ("stop" as const),
      usage: {
        inputTokens: response.usageMetadata?.promptTokenCount,
        outputTokens: response.usageMetadata?.candidatesTokenCount,
        totalTokens: response.usageMetadata?.totalTokenCount,
      },
      warnings: [],
    };
  };
  return {
    specificationVersion: "v2",
    provider: "auvantra-model-gateway",
    modelId: options.model,
    supportedUrls: {},
    doGenerate: generate,
    async doStream(input) {
      const result = await generate(input);
      return {
        stream: new ReadableStream<LanguageModelV2StreamPart>({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const part of result.content) {
              if (part.type === "text") {
                const id = crypto.randomUUID();
                controller.enqueue({ type: "text-start", id });
                controller.enqueue({
                  type: "text-delta",
                  id,
                  delta: part.text,
                });
                controller.enqueue({ type: "text-end", id });
              } else if (part.type === "tool-call") controller.enqueue(part);
            }
            controller.enqueue({
              type: "finish",
              finishReason: result.finishReason,
              usage: result.usage,
            });
            controller.close();
          },
        }),
      };
    },
  };
}
