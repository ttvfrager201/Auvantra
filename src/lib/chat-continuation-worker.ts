import { bindModelScope } from "./model-context";
import { recordModelUsage } from "./workspace-usage";
import { reserveAllowance, settleAllowance } from "./usage-reservations";
import { persistModelCost } from "./provider-costs";
import { abortable } from "./abort";
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { db } from "./db";
import {
  ChatContinuationStore,
  type ChatContinuation,
} from "./chat-continuation-store";
import { generateToolChat } from "./chat-generation";
import { createChatTools } from "./chat-tools";
import { chatToolServices } from "./chat-tool-services";
import { modelGateway } from "./model-gateway";
import { encodeAssistantContent } from "./chat-apps";
import { bridgeToolHistory } from "./gemini/context";
import type { Content } from "./model-protocol";

async function authorize(database: SupabaseClient, task: ChatContinuation) {
  if (!new ChatContinuationStore(db()).owns(task)) return false;
  const [member, agent, conversation] = await Promise.all([
    database
      .from("organization_members")
      .select("role")
      .eq("organization_id", task.viewer.orgId)
      .eq("user_id", task.viewer.id)
      .maybeSingle(),
    database
      .from("agents")
      .select("status")
      .eq("id", task.agentId)
      .eq("organization_id", task.viewer.orgId)
      .is("deleted_at", null)
      .maybeSingle(),
    database
      .from("chat_conversations")
      .select("pending_request,agent_id")
      .eq("id", task.conversationId)
      .eq("organization_id", task.viewer.orgId)
      .eq("user_id", task.viewer.id)
      .maybeSingle(),
  ]);
  if (member.error || agent.error || conversation.error)
    throw new Error("Continuation authorization lookup unavailable.");
  if (
    !member.data ||
    agent.data?.status !== "active" ||
    conversation.data?.agent_id !== task.agentId ||
    conversation.data?.pending_request !== task.requestId
  )
    return false;
  task.viewer.role = member.data.role;
  return true;
}
/** One bounded worker slice, using the same quota scheduler and execution authorization as HTTP chat. */
export async function tickChatContinuation(database: SupabaseClient) {
  const queue = new ChatContinuationStore(db());
  const task = queue.claim();
  if (!task) return false;
  const transition = (
    status: "queued" | "done" | "cancelled" | "failed" | "finalizing",
  ) =>
    queue.transition(
      task.viewer,
      task.conversationId,
      task.requestId,
      status,
      task.leaseToken,
    );
  const signal = AbortSignal.timeout(45000);
  try {
    if (!(await authorize(database, task))) {
      transition("cancelled");
      return true;
    }
    bindModelScope(task.viewer, task.requestId);
    if (task.exhausted)
      throw new Error(
        task.finalError || "The background check reached its execution limit.",
      );
    const renewed = await database
      .from("chat_conversations")
      .update({ lease_until: new Date(Date.now() + 90000).toISOString() })
      .eq("id", task.conversationId)
      .eq("organization_id", task.viewer.orgId)
      .eq("user_id", task.viewer.id)
      .eq("pending_request", task.requestId);
    if (renewed.error)
      throw new Error("Could not renew continuation conversation lease.");
    // A new quota-managed route may use another model/project; opaque signatures must not cross it.
    task.state.contents = bridgeToolHistory(
      task.state.contents,
      task.state.contents.length,
    ) as Content[];
    const tools = createChatTools(
      chatToolServices(task.viewer, signal, task, undefined, {
        database,
        readOnly: true,
        authorize: async () => {
          if (!(await authorize(database, task)))
            throw new Error(
              "Chat continuation was stopped or authorization changed.",
            );
        },
      }),
      () => {},
    );
    const { client, model } = await abortable(modelGateway(), signal);
    let modelReservation: string | undefined;
    const result = await generateToolChat({
      executionIdentity: {
        workspaceId: task.viewer.orgId,
        executionId: task.requestId,
      },
      client,
      model,
      beforeModel: async (n) => {
        modelReservation = await reserveAllowance(
          database,
          task.viewer,
          "work_credits",
          `chat-model:${task.requestId}:${n}:${crypto.randomUUID()}`,
          100,
          true,
        );
      },
      onModelFailure: async () => {
        console.warn("billing_model_usage_unknown", {
          reservation: modelReservation,
        });
      },
      onModelUsage: async (n, usage, actualModel) => {
        recordModelUsage(
          db(),
          task.viewer.orgId,
          `chat:${task.requestId}:${n}`,
          actualModel,
          usage,
        );
        await persistModelCost(
          database,
          task.viewer,
          `chat-model:${modelReservation}`,
          actualModel,
          usage,
          modelReservation,
        );
      },
      contents: [],
      systemInstruction: "",
      tools,
      signal,
      resume: task.state,
      emit: () => {},
      checkpoint: async (state) => {
        task.state = state;
        queue.save(task);
      },
      onMetrics: (metrics) =>
        console.info(
          "chat_continuation_metrics",
          JSON.stringify({ ...metrics, requestId: task.requestId }),
        ),
    });
    if (result.deferred) {
      transition("queued");
      return true;
    }
    if (!(await authorize(database, task))) {
      transition("cancelled");
      return true;
    }
    const chatReservation = await reserveAllowance(
      database,
      task.viewer,
      "chat_messages",
      `chat-message:${task.requestId}`,
    );
    const saved = await database.from("chat_messages").upsert(
      {
        conversation_id: task.conversationId,
        request_id: task.requestId,
        role: "assistant",
        content: encodeAssistantContent(
          result.answer,
          result.apps,
          result.receipts,
        ),
        model,
        tokens_in: result.usage.promptTokenCount,
        tokens_out: result.usage.candidatesTokenCount,
        total_tokens: result.usage.totalTokenCount,
      },
      {
        onConflict: "conversation_id,request_id,role",
        ignoreDuplicates: true,
      },
    );
    if (saved.error) throw new Error("Could not persist the continued reply.");
    await settleAllowance(database, chatReservation, 1);
    const released = await database
      .from("chat_conversations")
      .update({
        pending_request: null,
        lease_until: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", task.conversationId)
      .eq("organization_id", task.viewer.orgId)
      .eq("user_id", task.viewer.id)
      .eq("pending_request", task.requestId);
    if (released.error)
      throw new Error("Could not release the continued chat turn.");
    transition("done");
  } catch (error) {
    if (signal.aborted) {
      transition("queued");
      console.info(
        "chat_continuation_slice_timeout",
        JSON.stringify({
          requestId: task.requestId,
          cause: "45-second worker slice boundary; saved evidence retained",
        }),
      );
      return true;
    }
    // A failed/uncertain external operation remains in executeOnce and is never blindly dispatched again.
    task.finalError =
      "The background check could not finish. Completed observations are retained; no unverified changes are claimed.";
    queue.save(task);
    console.error(
      "chat_continuation_failed",
      JSON.stringify({
        requestId: task.requestId,
        cause:
          error instanceof Error ? error.message : "Unknown continuation error",
      }),
    );
    try {
      if (await authorize(database, task)) {
        const content = encodeAssistantContent(
          "The background check could not finish. Completed observations are retained; no unverified changes are claimed.",
          task.state.tools?.cards || [],
          task.state.tools?.receipts || [],
        );
        const savedFailure = await database.from("chat_messages").upsert(
          {
            conversation_id: task.conversationId,
            request_id: task.requestId,
            role: "assistant",
            content,
          },
          {
            onConflict: "conversation_id,request_id,role",
            ignoreDuplicates: true,
          },
        );
        if (savedFailure.error)
          throw new Error("Could not persist the final background response.");
        const releasedFailure = await database
          .from("chat_conversations")
          .update({ pending_request: null, lease_until: null })
          .eq("id", task.conversationId)
          .eq("user_id", task.viewer.id)
          .eq("organization_id", task.viewer.orgId)
          .eq("pending_request", task.requestId);
        if (releasedFailure.error)
          throw new Error("Could not release the background conversation.");
        transition("failed");
      } else transition("cancelled");
    } catch {
      // Retry final result persistence independently of model/tool execution.
      transition("finalizing");
    }
  }
  return true;
}
