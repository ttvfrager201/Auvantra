import type {
  LanguageModelV2,
  LanguageModelV2CallOptions,
  LanguageModelV2Content,
  LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import type {
  Content,
  Part,
  GenerateContentResponseUsageMetadata,
} from "@google/genai";
import type { GeminiClient } from "../gemini-routing";
import { executionDiagnostic } from "../execution-diagnostic";

/** Mastra model protocol backed exclusively by the application's managed Gemini client.
 * No API key, provider registry, or second retry/quota layer is used here. */
export function managedGeminiModel(options: {
  client: GeminiClient;
  model: string;
  signal: AbortSignal;
  before: (contents: Content[]) => Promise<void>;
  failed: () => Promise<void>;
  used: (
    usage: GenerateContentResponseUsageMetadata,
    model: string,
  ) => Promise<void>;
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
        if (part.type === "tool-call")
          return {
            functionCall: {
              id: part.toolCallId,
              name: part.toolName,
              args: part.input as Record<string, unknown>,
            },
          };
        if (part.type === "tool-result")
          return {
            functionResponse: {
              id: part.toolCallId,
              name: part.toolName,
              response: { result: part.output.value },
            },
          };
        throw new Error(
          "This development agent supports text and tool evidence only.",
        );
      });
      contents.push({
        role: message.role === "assistant" ? "model" : "user",
        parts,
      });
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
        model: options.model,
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
                        parametersJsonSchema: tool.inputSchema,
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
    const truncated = response.candidates?.[0]?.finishReason === "MAX_TOKENS";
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
    provider: "auvantra-managed-google",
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
