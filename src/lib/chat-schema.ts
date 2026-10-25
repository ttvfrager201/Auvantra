import { z } from "zod";

export const chatMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string().trim().min(1).max(3000),
  })
  .strict();

export const chatInputSchema = z
  .object({
    input: z.string().trim().min(1).max(3000),
    history: z.array(chatMessageSchema).max(12).default([]),
  })
  .strict()
  .refine(
    (value) =>
      value.history.reduce(
        (size, message) => size + message.content.length,
        value.input.length,
      ) <= 18000,
    "Conversation is too long. Start a new chat.",
  );

export const chatDecisionSchema = z
  .object({
    decision: z.enum(["respond", "clarify"]),
    message: z.string().trim().min(1).max(3000),
  })
  .strict();

export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatDecision = z.infer<typeof chatDecisionSchema>;
export type ChatResult = { decision: ChatDecision; model: string };

export const persistentChatSchema = z
  .object({
    agentId: z.uuid(),
    conversationId: z.uuid(),
    requestId: z.uuid(),
    input: z.string().trim().min(1).max(3000),
  })
  .strict();
export type SavedConversation = {
  id: string;
  agent_id: string;
  title: string;
  updated_at: string;
};
