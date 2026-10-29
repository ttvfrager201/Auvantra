import type {
  Content,
  FunctionCall,
  Part,
  GenerateContentResponseUsageMetadata,
} from "@google/genai";
import type { GeminiClient } from "./gemini-routing";
import type { createChatTools } from "./chat-tools";
import type { ChatApp, ChatReceipt } from "./chat-apps";

export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "apps"; apps: ChatApp[] }
  | { type: "activity"; text: string }
  | { type: "tool_result"; receipt: ChatReceipt };
const labels: Record<string, string> = {
  manage_saved_workflows: "Managing saved workflows",
  list_connected_apps: "Checking your connected apps",
  get_app_tool_schema: "Preparing app tool parameters",
  execute_app_tool: "Running the app action",
  discover_app_tools: "Discovering app capabilities",
  find_workflow_apps: "Finding apps for your workflow",
  show_app_connections: "Preparing app connections",
};

export async function generateToolChat({
  client,
  model,
  contents,
  systemInstruction,
  tools,
  emit,
  signal,
}: {
  client: GeminiClient;
  model: string;
  contents: Content[];
  systemInstruction: string;
  tools?: ReturnType<typeof createChatTools>;
  emit: (event: ChatEvent) => void;
  signal: AbortSignal;
}) {
  let answer = "";
  const usage: GenerateContentResponseUsageMetadata = {
    promptTokenCount: 0,
    candidatesTokenCount: 0,
    totalTokenCount: 0,
  };
  let callsUsed = 0;
  const append = (text: string) => {
    answer += text;
    if (answer.length > 16000)
      throw new Error("Response too long. Please ask a narrower question.");
    emit({ type: "delta", text });
  };
  for (let round = 0; round < 7; round++) {
    signal.throwIfAborted();
    const enableTools = !!tools && round < 6 && callsUsed < 12;
    const stream = await client.models.generateContentStream({
      model,
      contents,
      config: {
        systemInstruction,
        ...(enableTools
          ? { tools: [{ functionDeclarations: tools.declarations }] }
          : {}),
        maxOutputTokens: 2048,
        ...(model.startsWith("gemini-2.5-")
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : {}),
        httpOptions: { timeout: 45000 },
        abortSignal: signal,
      },
    });
    const parts: Part[] = [];
    const calls: FunctionCall[] = [];
    let finish: string | undefined;
    let roundUsage: GenerateContentResponseUsageMetadata | undefined;
    for await (const chunk of stream) {
      if (chunk.usageMetadata) roundUsage = chunk.usageMetadata;
      if (chunk.candidates?.[0]?.finishReason)
        finish = chunk.candidates[0].finishReason;
      const chunkParts = chunk.candidates?.[0]?.content?.parts || [];
      parts.push(...chunkParts);
      calls.push(
        ...chunkParts.flatMap((part) =>
          part.functionCall ? [part.functionCall] : [],
        ),
      );
      const text = chunkParts.length
        ? chunkParts
            .filter((part) => !part.thought)
            .map((part) => part.text || "")
            .join("")
        : chunk.text;
      if (text) append(text);
    }
    for (const key of [
      "promptTokenCount",
      "candidatesTokenCount",
      "totalTokenCount",
    ] as const)
      usage[key] = (usage[key] || 0) + (roundUsage?.[key] || 0);
    if (finish && !["STOP", "MAX_TOKENS"].includes(finish))
      throw new Error(
        "Gemini could not complete this reply. Try rephrasing your message.",
      );
    if (!calls.length) {
      if (!answer.trim())
        append(
          tools?.cards.length
            ? "Here are apps that can help. Select an app to connect it here in chat."
            : "Please tell me a little more about the workflow you want to build.",
        );
      return {
        answer,
        usage,
        apps: tools?.cards || [],
        receipts: tools?.receipts || [],
      };
    }
    // Preserve the model's original parts, including Gemini thought signatures.
    contents.push({ role: "model", parts });
    const results: Part[] = [];
    for (const call of calls) {
      signal.throwIfAborted();
      callsUsed++;
      const name = call.name || "unknown";
      let response: Record<string, unknown>;
      try {
        if (!tools || !enableTools || callsUsed > 12)
          throw new Error("Tool limit reached");
        emit({
          type: "activity",
          text:
            name === "execute_app_tool" && typeof call.args?.tool === "string"
              ? `Running ${call.args.tool}`
              : labels[name] || "Checking app capabilities",
        });
        let abort: (() => void) | undefined;
        try {
          response = await Promise.race([
            tools.run(name, call.args || {}),
            new Promise<never>((_, reject) => {
              abort = () => reject(signal.reason);
              signal.addEventListener("abort", abort, { once: true });
            }),
          ]);
        } finally {
          if (abort) signal.removeEventListener("abort", abort);
        }
      } catch {
        response = {
          error:
            "The app operation could not be completed or verified. Check required arguments against its schema and use connected apps only. Do not invent results, automatically repeat an uncertain action, or claim it succeeded. Offer reconnection if access has expired.",
        };
      }
      results.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name,
          response,
        },
      });
    }
    contents.push({ role: "user", parts: results });
  }
  throw new Error("Please retry with a more specific workflow.");
}
