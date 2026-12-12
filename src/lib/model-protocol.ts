/** Stable application protocol. Its serializable content shape also reads existing checkpoints. */
export interface FunctionCall {
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
}
export interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: FunctionCall;
  functionResponse?: {
    id?: string;
    name?: string;
    response?: Record<string, unknown>;
  };
}
export interface Content {
  role?: string;
  parts?: Part[];
}
export interface FunctionDeclaration {
  name?: string;
  description?: string;
  parametersJsonSchema?: unknown;
}
export interface ModelUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  cachedContentTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
  provider?: string;
  upstreamProvider?: string;
  costUsd?: number;
  escalated?: boolean;
  generationId?: string;
}
export interface ModelRequest {
  model: string;
  contents: string | Content[];
  config?: {
    systemInstruction?: string;
    tools?: { functionDeclarations?: FunctionDeclaration[] }[];
    maxOutputTokens?: number;
    responseMimeType?: string;
    responseJsonSchema?: unknown;
    abortSignal?: AbortSignal;
    httpOptions?: { timeout?: number };
    thinkingConfig?: { thinkingBudget: number };
  };
}
export interface ModelResult {
  modelVersion?: string;
  usageMetadata?: ModelUsage;
  candidates?: { finishReason?: string; content?: Content }[];
  text?: string;
}
export interface ModelClient {
  advancedModel?: string;
  models: {
    generateContent(input: ModelRequest): Promise<ModelResult>;
    generateContentStream(
      input: ModelRequest,
    ): Promise<AsyncIterable<ModelResult>>;
  };
}
