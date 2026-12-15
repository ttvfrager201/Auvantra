import type { Json } from "../effects";
export type Tier = "haiku" | "sonnet";
export type Purpose =
  | "conversation"
  | "tools"
  | "extract"
  | "classify"
  | "summarize"
  | "repair"
  | "planning"
  | "compile"
  | "ambiguous"
  | "recovery"
  | "judge";
export interface ToolCall {
  id: string;
  name: string;
  args: Json;
}
export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  cacheBoundary?: boolean;
  toolCallId?: string;
  toolCalls?: ToolCall[];
  continuation?: Json;
}
export interface Tool {
  name: string;
  description: string;
  schema: Json;
  optional?: boolean;
}
export interface ChatInput {
  operation: string;
  purpose: Purpose;
  risk: "low" | "medium" | "high";
  progress?: {
    verifiedSteps: number;
    validationFailures: number;
    stalled: boolean;
  };
  messages: Message[];
  optionalContext?: Message[];
  tools?: Tool[];
  schema?: Record<string, Json>;
  optional?: boolean;
  stream?: boolean;
}
export interface Usage {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
}
export interface Reply {
  text: string;
  toolCalls: ToolCall[];
  finish: string;
  model: string | null;
  provider: string | null;
  executionId: string | null;
  usage: Usage;
  reportedMicros: number | null;
  continuation?: Json;
}
export interface Answer extends Reply {
  costMicros: number | null;
  costProvenance: "reported" | "estimated" | "unknown";
  attemptId: string;
}
export const unknownUsage = (): Usage => ({
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
  reasoning: null,
});
export type Fault =
  | "auth"
  | "permission"
  | "capacity"
  | "connection"
  | "timeout"
  | "cancelled"
  | "interrupted"
  | "invalid"
  | "unavailable";
export class ProviderFault extends Error {
  constructor(
    readonly kind: Fault,
    readonly unbilled = false,
    readonly observation?: Pick<Reply, "executionId" | "model" | "provider">,
  ) {
    super("Model transport: " + kind);
  }
}
export class BudgetExhausted extends Error {
  constructor(message = "Insufficient runtime budget") {
    super(message);
  }
}
export class OutcomeUnknown extends Error {
  constructor() {
    super("Attempt awaits billing reconciliation");
  }
}
