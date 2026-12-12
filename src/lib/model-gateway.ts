import "server-only";
import { openRouterGateway } from "./openrouter";
import { internalMeter } from "./model-accounting";
import type { ModelClient, ModelRequest } from "./model-protocol";

export async function modelGateway(
  onActivity?: (text: string) => void,
): Promise<{ client: ModelClient; readonly model: string }> {
  const provider =
    process.env.MODEL_PROVIDER ||
    (process.env.OPENROUTER_API_KEY ? "openrouter" : "gemini");
  if (provider === "openrouter") return openRouterGateway(process.env);
  if (provider !== "gemini") throw new Error("Unknown MODEL_PROVIDER");
  const { geminiConfig } = await import("./gemini");
  return geminiConfig(onActivity);
}

/** Plain generation for callers without a durable engine meter. */
export async function meteredGeneration(
  client: ModelClient,
  request: ModelRequest,
) {
  const settle = await internalMeter(
    Buffer.byteLength(JSON.stringify(request)),
    request.config?.maxOutputTokens || 2048,
    request.model,
  );
  const result = await client.models.generateContent(request);
  if (result.usageMetadata)
    await settle(result.usageMetadata, result.modelVersion || request.model);
  return result;
}
