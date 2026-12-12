import type { Json } from "./effects";

export interface ChatRequest {
  tier: "haiku" | "sonnet";
  messages: {
    role: "system" | "user" | "assistant" | "tool";
    content: string;
  }[];
  tools: { name: string; description: string; schema: Json }[];
}

export interface ChatResponse {
  text: string;
  toolCalls: { id: string; name: string; args: Json }[];
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number };
  costMicros: number;
  model: string;
}

export interface AiGateway {
  chat(request: ChatRequest): Promise<ChatResponse>;
}

/** Phase 2 accepts only an explicitly supplied test double. */
export interface FakeOnlyGateway extends AiGateway {
  readonly fake: true;
}
