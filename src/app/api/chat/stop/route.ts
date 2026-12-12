import { enabled, stopTurn } from "@/lib/runtime/alex/http";
import { db } from "@/lib/db";
import { ChatContinuationStore } from "@/lib/chat-continuation-store";
import { requireViewer, AppError } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { persistentChatSchema } from "@/lib/chat-schema";
import { trustedRequestOrigin } from "@/lib/request-origin";
import { cancelChatTurn } from "@/lib/chat-cancellation";
import { abortable } from "@/lib/abort";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    if (!trustedRequestOrigin(req, process.env.APP_URL))
      throw new AppError("Request origin is not allowed.", 403);
    const viewer = await requireViewer();
    const raw = await req.text();
    if (raw.length > 16000) throw new AppError("Request too large.", 413);
    const input = persistentChatSchema.parse(JSON.parse(raw));
    const database = await createClient();
    const signal = AbortSignal.timeout(12000);
    const agent = await database
      .from("agents")
      .select("id")
      .eq("id", input.agentId)
      .eq("organization_id", viewer.orgId)
      .is("deleted_at", null)
      .abortSignal(signal)
      .maybeSingle();
    if (agent.error || !agent.data) throw new AppError("Agent not found.", 404);
    const created = await database
      .from("chat_conversations")
      .upsert(
        {
          id: input.conversationId,
          organization_id: viewer.orgId,
          user_id: viewer.id,
          agent_id: input.agentId,
          title: input.input.slice(0, 100),
        },
        { onConflict: "id", ignoreDuplicates: true },
      )
      .abortSignal(signal);
    if (created.error)
      throw new AppError("Could not stop this conversation.", 503);
    const conversation = await database
      .from("chat_conversations")
      .select("agent_id")
      .eq("id", input.conversationId)
      .eq("user_id", viewer.id)
      .eq("organization_id", viewer.orgId)
      .abortSignal(signal)
      .maybeSingle();
    if (!conversation.data || conversation.data.agent_id !== input.agentId)
      throw new AppError("Conversation not found.", 404);
    if (await enabled(database, viewer.orgId))
      return Response.json({ stopped: !!(await stopTurn(viewer, input)) });
    new ChatContinuationStore(db()).transition(
      viewer,
      input.conversationId,
      input.requestId,
      "cancelled",
    );
    const finished = cancelChatTurn({
      orgId: viewer.orgId,
      userId: viewer.id,
      conversationId: input.conversationId,
      requestId: input.requestId,
    });
    // Let the worker persist its partial response and tool receipts first.
    if (finished)
      try {
        await abortable(finished, AbortSignal.timeout(5500));
      } catch {
        /* Durable marker below also stops a late worker. */
      }
    // A stop arriving before the send is claimed must prevent that late send from generating.
    const marker = await database
      .from("chat_messages")
      .upsert(
        [
          {
            conversation_id: input.conversationId,
            request_id: input.requestId,
            role: "user",
            content: input.input,
          },
          {
            conversation_id: input.conversationId,
            request_id: input.requestId,
            role: "assistant",
            content: "Response stopped.",
          },
        ],
        {
          onConflict: "conversation_id,request_id,role",
          ignoreDuplicates: true,
        },
      )
      .abortSignal(signal);
    if (marker.error)
      throw new AppError(
        "Could not confirm the stopped response. Retry stopping.",
        503,
      );
    const released = await database
      .rpc("finish_chat_turn", {
        p_conversation: input.conversationId,
        p_request: input.requestId,
      })
      .abortSignal(signal);
    // A worker may already have released this exact turn. Never release a different turn.
    if (released.error && !/Chat lease expired/.test(released.error.message))
      throw new AppError(
        "Could not release the stopped response. Retry stopping.",
        503,
      );
    return Response.json(
      { stopped: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof AppError
            ? error.message
            : "Could not stop the response. Please retry.",
      },
      { status: error instanceof AppError ? error.status : 503 },
    );
  }
}
