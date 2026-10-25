"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowUp,
  Bot,
  ChevronRight,
  Code2,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  SquareSplitHorizontal,
  X,
} from "lucide-react";
import type { Agent } from "@/lib/types";
import {
  type ChatMessage,
  type ChatResult,
  type SavedConversation,
} from "@/lib/chat-schema";

type Message = ChatMessage & {
  id: string;
  request_id?: string;
  result?: ChatResult;
};
type Conversation = {
  id: string;
  messages: Message[];
  input: string;
  error: string;
  retry?: { input: string; requestId: string };
};
const blank = (): Conversation => ({
  id: crypto.randomUUID(),
  messages: [],
  input: "",
  error: "",
});

function restored(id: string, messages: Message[]): Conversation {
  const last = messages.at(-1);
  const retry =
    last?.role === "user" && last.request_id
      ? { input: last.content, requestId: last.request_id }
      : undefined;
  return {
    id,
    messages,
    input: "",
    error: retry
      ? "This message has no completed reply. Retry to recover or generate it."
      : "",
    retry,
  };
}

export function AgentChat({
  agents,
  geminiEnabled,
  compact = false,
  onClose,
  onCreate,
  agentId,
  onAgentChange,
}: {
  agents: Agent[];
  geminiEnabled: boolean;
  compact?: boolean;
  onClose?: () => void;
  onCreate?: () => void;
  agentId?: string;
  onAgentChange?: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(
    agents.find((agent) => agent.status === "active")?.id ||
      agents[0]?.id ||
      "",
  );
  const [conversations, setConversations] = useState<
    Record<string, Conversation>
  >({});
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<SavedConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [conversationVersion, setConversationVersion] = useState(0);
  const selected =
    agents.find((agent) => agent.id === (agentId || selectedId)) ||
    agents.find((agent) => agent.status === "active") ||
    agents[0];
  const key = selected?.id || "empty";
  const empty = useRef<Conversation | null>(null);
  if (!empty.current) empty.current = blank();
  const conversation = conversations[key] || empty.current;
  const end = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const inputId = useId();
  const hasMessages = conversation.messages.length > 0;
  const canSend =
    !!selected && selected.status === "active" && !pending && !loading;

  function update(patch: Partial<Conversation>, target = key) {
    setConversations((previous) => ({
      ...previous,
      [target]: { ...(previous[target] || empty.current!), ...patch },
    }));
  }
  useEffect(() => {
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    end.current?.scrollIntoView({
      behavior: reduced ? "instant" : "smooth",
      block: "nearest",
    });
  }, [key, conversation.messages, pending]);

  async function refreshSaved() {
    const response = await fetch("/api/chat");
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "Could not load conversations.");
    setSaved(data.conversations);
    return data.conversations as SavedConversation[];
  }
  async function resume(id: string, target = key) {
    const response = await fetch(`/api/chat?conversationId=${id}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load messages.");
    update(restored(id, data.messages), target);
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    (async () => {
      try {
        const list = await refreshSaved();
        if (!active) return;
        if (!conversations[key]) {
          const latest = list.find((c) => c.agent_id === key);
          if (latest) {
            const response = await fetch(
              `/api/chat?conversationId=${latest.id}`,
            );
            const data = await response.json();
            if (!response.ok) throw new Error(data.error);
            if (active) update(restored(latest.id, data.messages), key);
          } else update(blank(), key);
        }
      } catch (e) {
        if (active)
          update(
            { error: e instanceof Error ? e.message : "Could not load chat." },
            key,
          );
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // Load once per selected agent; local drafts stay intact while switching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  async function manage(operation: "rename" | "delete") {
    if (inFlight.current) return;
    const title =
      operation === "rename"
        ? window.prompt(
            "Conversation name",
            saved.find((c) => c.id === conversation.id)?.title ||
              "New conversation",
          )
        : undefined;
    if (operation === "rename" && !title?.trim()) return;
    inFlight.current = true;
    setPending(true);
    try {
      const r = await fetch("/api/chat", {
        method: operation === "rename" ? "PATCH" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: conversation.id,
          ...(title ? { title } : {}),
        }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      if (operation === "delete") update(blank());
      await refreshSaved();
    } catch (e) {
      update({
        error:
          e instanceof Error ? e.message : "Could not update conversation.",
      });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function send(retry = false) {
    const input = retry ? conversation.retry?.input : conversation.input.trim();
    if (!canSend || !input || inFlight.current) return;
    const requestId = retry
      ? conversation.retry!.requestId
      : crypto.randomUUID();
    const target = key;
    const messages: Message[] = retry
      ? conversation.messages.filter((m) => m.id !== `reply-${requestId}`)
      : [
          ...conversation.messages,
          { id: requestId, role: "user", content: input },
        ];
    const assistant: Message = {
      id: `reply-${requestId}`,
      role: "assistant",
      content: "",
    };
    update({ messages, input: "", error: "", retry: undefined }, target);
    inFlight.current = true;
    setPending(true);
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input,
          agentId: selected.id,
          conversationId: conversation.id,
          requestId,
        }),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || "Could not get a response.");
      }
      if (!response.body)
        throw new Error("Streaming is unavailable. Please retry.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;
      try {
        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.type === "error") throw new Error(event.error);
            if (event.type === "delta") {
              assistant.content += event.text;
              update({ messages: [...messages, { ...assistant }] }, target);
            }
            if (event.type === "done") completed = true;
          }
          if (done) break;
        }
      } finally {
        reader.releaseLock();
      }
      if (!completed)
        throw new Error(
          "The connection ended before the reply was saved. Retry to recover it.",
        );
      await refreshSaved();
    } catch (error) {
      update(
        {
          messages,
          retry: { input, requestId },
          error:
            error instanceof Error
              ? error.message
              : "Could not get a response. Please retry.",
        },
        target,
      );
    } finally {
      inFlight.current = false;
      setPending(false);
      textarea.current?.focus();
    }
  }

  return (
    <section
      className={`agent-chat ${compact ? "agent-chat-compact" : ""}`}
      aria-busy={pending}
      aria-label={compact ? "Workspace assistant" : "Agent conversation"}
    >
      <header className="ac-header">
        <h2>
          {compact ? (
            <Sparkles size={16} />
          ) : (
            <SquareSplitHorizontal size={16} />
          )}{" "}
          {compact ? "AgentOS AI" : "Agent Chat"}
        </h2>
        <div className="ac-header-actions">
          <button
            type="button"
            className="icon-button"
            aria-label="New conversation"
            title="New conversation"
            disabled={pending || loading || !hasMessages}
            onClick={() => {
              update(blank());
              setConversationVersion((version) => version + 1);
              textarea.current?.focus();
            }}
          >
            <RotateCcw size={15} />
          </button>
          {onClose && (
            <button
              className="icon-button"
              aria-label="Close assistant"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </header>
      <div className="ac-agent-row">
        <Bot size={14} />
        <label className="sr-only" htmlFor={`${inputId}-agent`}>
          Chat with agent
        </label>
        <select
          id={`${inputId}-agent`}
          value={selected?.id || ""}
          disabled={pending || loading || !agents.length}
          onChange={(event) => {
            setSelectedId(event.target.value);
            onAgentChange?.(event.target.value);
          }}
        >
          {!agents.length && <option value="">No agents yet</option>}
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
              {agent.status === "paused" ? " · Paused" : ""}
            </option>
          ))}
        </select>
        <select
          className="ac-session-note"
          aria-label="Saved conversations"
          value={
            saved.some((c) => c.id === conversation.id) ? conversation.id : ""
          }
          disabled={pending || loading}
          onChange={async (e) => {
            const id = e.target.value;
            if (!id) return;
            setLoading(true);
            try {
              await resume(id);
            } catch (e) {
              update({
                error:
                  e instanceof Error
                    ? e.message
                    : "Could not load conversation.",
              });
            } finally {
              setLoading(false);
            }
          }}
        >
          <option value="">New conversation</option>
          {saved
            .filter((c) => c.agent_id === key)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
        </select>
        {saved.some((c) => c.id === conversation.id) && (
          <>
            <button
              type="button"
              className="icon-button"
              aria-label="Rename conversation"
              title="Rename conversation"
              disabled={pending || loading}
              onClick={() => void manage("rename")}
            >
              ✎
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Delete conversation"
              title="Delete conversation"
              disabled={pending || loading}
              onClick={() => void manage("delete")}
            >
              <X size={13} />
            </button>
          </>
        )}
      </div>
      <div
        key={`${key}-${conversationVersion}`}
        className="ac-body"
        role="log"
        aria-label="Conversation messages"
        aria-live="polite"
        aria-relevant="additions"
      >
        {!hasMessages ? (
          <div className="ac-welcome">
            <span className="ac-welcome-icon">
              <Sparkles size={23} />
            </span>
            <h3>
              {compact
                ? "How can I help with your agents?"
                : "What can I help you accomplish?"}
            </h3>
            <p>
              {!selected
                ? "Create your first agent to start a conversation."
                : selected.status === "paused"
                  ? "This agent is paused. Resume it on the Agents page to chat."
                  : compact
                    ? "Ask a question about your agent or refine its instructions."
                    : "Describe a goal, ask a question, or work through an idea with your agent."}
            </p>
            {selected && selected.status === "active" && compact && (
              <button
                className="ac-suggestion"
                onClick={() => {
                  update({
                    input: `Help me improve the instructions for ${selected.name}.`,
                  });
                  textarea.current?.focus();
                }}
              >
                Help me configure {selected.name}.<ChevronRight size={13} />
              </button>
            )}
            {!selected && onCreate && (
              <button className="button primary" onClick={onCreate}>
                <Plus size={14} />
                Create agent
              </button>
            )}
          </div>
        ) : (
          <div className="ac-messages">
            {conversation.messages.map((message) => (
              <article
                key={message.id}
                className={`ac-message ac-message-${message.role}`}
              >
                <div className="ac-message-label">
                  {message.role === "assistant" ? (
                    <>
                      <span className="ac-message-avatar">
                        <Sparkles size={13} />
                      </span>
                      {selected?.name}
                    </>
                  ) : (
                    "You"
                  )}
                </div>
                <p>{message.content}</p>
                {message.result && (
                  <details>
                    <summary>
                      <Code2 size={13} />
                      Validated JSON
                      <ChevronRight size={12} />
                    </summary>
                    <pre>
                      {JSON.stringify(message.result.decision, null, 2)}
                    </pre>
                    <span className="ac-model">{message.result.model}</span>
                  </details>
                )}
              </article>
            ))}
          </div>
        )}
        {(pending || loading) && (
          <div className="ac-thinking" role="status">
            <span className="ac-thinking-icon">
              <Sparkles size={14} />
            </span>
            <span>{loading ? "Loading conversation" : "Thinking"}</span>
            <span className="w-dots">
              <i />
              <i />
              <i />
            </span>
            <div className="ac-thinking-track" aria-hidden="true">
              <span />
            </div>
          </div>
        )}
        <div ref={end} />
      </div>
      {conversation.error && (
        <div className="ac-error" role="alert">
          {conversation.error}
          {conversation.retry && (
            <button
              type="button"
              className="button"
              disabled={pending || loading}
              onClick={() => void send(true)}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <form
        className="ac-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label className="sr-only" htmlFor={inputId}>
          Message your agent
        </label>
        <textarea
          ref={textarea}
          id={inputId}
          rows={2}
          maxLength={3000}
          value={conversation.input}
          disabled={!selected || selected.status !== "active"}
          placeholder={compact ? "Ask a question…" : "Ask AgentOS anything…"}
          onChange={(event) => update({ input: event.target.value })}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="ac-composer-toolbar">
          <div>
            {onCreate && (
              <button
                className="icon-button"
                type="button"
                aria-label="Create agent"
                title="Create agent"
                onClick={onCreate}
              >
                <Plus size={17} />
              </button>
            )}
            <span>Gemini</span>
          </div>
          <button
            className="ac-send"
            type="submit"
            aria-label="Send message"
            disabled={!canSend || !conversation.input.trim()}
          >
            {pending ? (
              <Loader2 size={17} className="w-spin" />
            ) : (
              <ArrowUp key="send" size={17} className="ac-send-arrow" />
            )}
          </button>
        </div>
      </form>
      <footer className="ac-footer">
        Messages are sent to Gemini. Conversations are saved to your workspace.
      </footer>
    </section>
  );
}
