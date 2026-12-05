"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  Bot,
  ChevronRight,
  Code2,
  Loader2,
  Plus,
  Plug,
  RotateCcw,
  Sparkles,
  SquareSplitHorizontal,
  Square,
  X,
} from "lucide-react";
import { UsageVisibility, useWorkspaceUsage } from "./workspace-usage";
import { usageBlocksTask } from "@/lib/usage-visibility";
import { abortable } from "@/lib/abort";
import { consumeChatStream, CHAT_RESPONSE_TIMEOUT_MS } from "@/lib/chat-stream";
import type { Agent } from "@/lib/types";
import {
  chatAppsSchema,
  chatReceiptSchema,
  type ChatApp,
  type ChatReceipt,
} from "@/lib/chat-apps";
import { AppLogo, ChatIntegrations } from "./chat-integrations";
import { MarkdownMessage } from "./markdown-message";
import { ChatConversations } from "./chat-conversations";
import { UniversalToolResult } from "./universal-tool-result";
import {
  type ChatMessage,
  type ChatResult,
  type SavedConversation,
} from "@/lib/chat-schema";

type Message = ChatMessage & {
  id: string;
  request_id?: string;
  result?: ChatResult;
  apps?: ChatApp[];
  receipts?: ChatReceipt[];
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

function chatFetch(url: string, init: RequestInit = {}) {
  const signal = init.signal || AbortSignal.timeout(20000);
  return abortable(fetch(url, { ...init, signal }), signal);
}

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
  const usage = useWorkspaceUsage();
  const [usageOpen, setUsageOpen] = useState(false);
  const usagePanelId = useId();
  const [selectedId, setSelectedId] = useState(
    agents.find((agent) => agent.status === "active")?.id ||
      agents[0]?.id ||
      "",
  );
  const [conversations, setConversations] = useState<
    Record<string, Conversation>
  >({});
  const [pending, setPending] = useState(false);
  const [activity, setActivity] = useState("");
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState("");
  const stopOperation = useRef<Promise<void> | null>(null);
  const activeTurn = useRef<{
    input: string;
    agentId: string;
    conversationId: string;
    requestId: string;
  } | null>(null);
  const stopInFlight = useRef(false);
  const [appsOpen, setAppsOpen] = useState(false);
  const [appSelection, setAppSelection] = useState<ChatApp | null>(null);
  const [connectionNotice, setConnectionNotice] = useState("");
  const handleConnected = useCallback((slug: string, name: string) => {
    setConnectionNotice(
      `${name} connected. Ask your agent to explore its capabilities.`,
    );
    setConversations((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([key, conversation]) => [
          key,
          {
            ...conversation,
            messages: conversation.messages.map((message) => ({
              ...message,
              apps: message.apps?.map((app) =>
                app.slug === slug ? { ...app, connected: true } : app,
              ),
            })),
          },
        ]),
      ),
    );
  }, []);
  useEffect(() => {
    if (!connectionNotice) return;
    const timer = window.setTimeout(() => setConnectionNotice(""), 7000);
    return () => window.clearTimeout(timer);
  }, [connectionNotice]);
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
  useEffect(() => {
    const field = textarea.current;
    if (!field) return;
    field.style.height = "0px";
    field.style.height = `${Math.min(field.scrollHeight, 112)}px`;
  }, [conversation.input, key]);
  const inFlight = useRef(false);
  const requestController = useRef<AbortController | null>(null);
  useEffect(() => () => requestController.current?.abort(), []);
  const dashboardDraftLoaded = useRef(false);
  useEffect(() => {
    if (compact || loading || dashboardDraftLoaded.current) return;
    dashboardDraftLoaded.current = true;
    const draft = sessionStorage.getItem("alex-dashboard-draft");
    if (draft) {
      setConversations((previous) => ({
        ...previous,
        [key]: { ...(previous[key] || blank()), input: draft },
      }));
      sessionStorage.removeItem("alex-dashboard-draft");
      textarea.current?.focus();
    }
  }, [compact, loading, key]);
  const inputId = useId();
  const hasMessages = conversation.messages.length > 0;
  const canSend =
    !!selected &&
    selected.status === "active" &&
    !pending &&
    !loading &&
    !stopping;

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
    const response = await chatFetch("/api/chat");
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "Could not load conversations.");
    setSaved(data.conversations);
    return data.conversations as SavedConversation[];
  }
  async function resume(id: string, target = key) {
    const response = await chatFetch(`/api/chat?conversationId=${id}`);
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
        if (!conversations[key]) update(blank(), key);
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

  function newConversation() {
    update(blank());
    setConversationVersion((version) => version + 1);
    textarea.current?.focus();
  }
  async function openConversation(savedConversation: SavedConversation) {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      await resume(savedConversation.id, savedConversation.agent_id);
      setSelectedId(savedConversation.agent_id);
      onAgentChange?.(savedConversation.agent_id);
      setConversationVersion((version) => version + 1);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }
  async function manage(
    savedConversation: SavedConversation,
    operation: "rename" | "delete",
    title?: string,
  ) {
    if (inFlight.current)
      throw new Error("Wait for the current operation to finish.");
    inFlight.current = true;
    setUsageOpen(false);
    setPending(true);
    try {
      const response = await chatFetch("/api/chat", {
        method: operation === "rename" ? "PATCH" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: savedConversation.id,
          ...(operation === "rename" ? { title } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Could not update conversation.");
      if (operation === "delete") {
        setSaved((previous) =>
          previous.filter((c) => c.id !== savedConversation.id),
        );
        setConversations((previous) =>
          Object.fromEntries(
            Object.entries(previous).map(([agentKey, value]) => [
              agentKey,
              value.id === savedConversation.id ? blank() : value,
            ]),
          ),
        );
      } else
        setSaved((previous) =>
          previous.map((c) =>
            c.id === savedConversation.id ? { ...c, title: title! } : c,
          ),
        );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function stopResponse() {
    const turn = activeTurn.current;
    if (!turn || stopInFlight.current) return;
    stopInFlight.current = true;
    setStopping(true);
    setStopError("");
    setActivity("Stopping response");
    // Confirm release on the server before allowing another message.
    stopOperation.current = (async () => {
      try {
        const response = await chatFetch("/api/chat/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(turn),
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(data.error || "Could not stop the response.");
        setStopping(false);
        activeTurn.current = null;
        void refreshSaved().catch(() => {});
      } catch (error) {
        setStopError(
          error instanceof Error
            ? error.message
            : "Could not stop the response. Retry stopping.",
        );
      } finally {
        stopInFlight.current = false;
      }
    })();
    requestController.current?.abort(
      new DOMException("Response stopped.", "AbortError"),
    );
  }
  async function send(retry = false, suppliedInput?: string) {
    const input = retry
      ? conversation.retry?.input
      : (suppliedInput ?? conversation.input.trim());
    if (
      !canSend ||
      !input ||
      inFlight.current ||
      (!retry && usageBlocksTask(usage.data, "chat"))
    )
      return;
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
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(CHAT_RESPONSE_TIMEOUT_MS),
    ]);
    requestController.current = controller;
    activeTurn.current = {
      input,
      agentId: selected.id,
      conversationId: conversation.id,
      requestId,
    };
    stopOperation.current = null;
    update({ messages, input: "", error: "", retry: undefined }, target);
    inFlight.current = true;
    setPending(true);
    setActivity("Sending message");
    const currentMessages = () =>
      assistant.content || assistant.apps?.length || assistant.receipts?.length
        ? [...messages, { ...assistant }]
        : messages;
    try {
      const response = await chatFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input,
          agentId: selected.id,
          conversationId: conversation.id,
          requestId,
        }),
        signal,
      });
      if (!response.ok) {
        const data = await abortable(response.json(), signal);
        throw new Error(data.error || "Could not get a response.");
      }
      if (!response.body)
        throw new Error("Streaming is unavailable. Please retry.");
      let continued = false;
      await consumeChatStream(response.body, signal, (event) => {
        if (event.type === "continuation") continued = true;
        if (event.type === "delta") {
          assistant.content += event.text;
          setActivity("Writing response");
          update({ messages: currentMessages() }, target);
        }
        if (event.type === "apps") {
          assistant.apps = chatAppsSchema.parse(event.apps);
          update({ messages: currentMessages() }, target);
        }
        if (event.type === "tool_result") {
          assistant.receipts = [
            ...(assistant.receipts || []),
            chatReceiptSchema.parse(event.receipt),
          ].slice(-12);
          update({ messages: currentMessages() }, target);
        }
        if (event.type === "activity")
          setActivity(String(event.text).slice(0, 100));
      });
      if (continued) {
        setActivity("Continuing your check in the background");
        // Each poll has a short request timeout; the durable task outlives the HTTP stream.
        let completed = false;
        for (let poll = 0; poll < 90; poll++) {
          controller.signal.throwIfAborted();
          const progress = await chatFetch(
            `/api/chat?conversationId=${conversation.id}`,
            {
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(10000),
              ]),
            },
          );
          const data = await progress.json();
          if (!progress.ok)
            throw new Error(
              data.error || "Could not load background progress.",
            );
          if (
            data.messages.some(
              (m: { role: string; request_id: string }) =>
                m.role === "assistant" && m.request_id === requestId,
            )
          ) {
            update(restored(conversation.id, data.messages), target);
            completed = true;
            break;
          }
          if (!data.continuation)
            throw new Error(
              "The background task is no longer active. Reopen this conversation to see saved observations.",
            );
          await abortable(
            new Promise((resolve) => setTimeout(resolve, 2000)),
            controller.signal,
          );
        }
        if (!completed) {
          assistant.content +=
            "\n\nYour check is saved and is continuing in the background. Reopen this conversation for the result.";
          update({ messages: currentMessages() }, target);
        }
      }
      // Updating the history sidebar must never hold the completed reply open.
      void refreshSaved().catch(() => {});
    } catch (error) {
      if (controller.signal.aborted) {
        assistant.content = assistant.content
          ? `${assistant.content}\n\nResponse stopped.`
          : "Response stopped.";
        update(
          { messages: currentMessages(), error: "", retry: undefined },
          target,
        );
      } else {
        update(
          {
            messages: currentMessages(),
            retry: { input, requestId },
            error: signal.aborted
              ? "The AI response timed out. Please retry."
              : error instanceof Error
                ? error.message
                : "Could not get a response. Please retry.",
          },
          target,
        );
      }
    } finally {
      if (controller.signal.aborted && stopOperation.current)
        await stopOperation.current;
      if (!controller.signal.aborted) activeTurn.current = null;
      if (requestController.current === controller)
        requestController.current = null;
      inFlight.current = false;
      setPending(false);
      setActivity("");
      void usage.refresh();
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
        {!compact && (
          <span className="ac-hero-avatar" aria-hidden="true">
            {selected?.name.slice(0, 1) || "A"}
          </span>
        )}
        <h2>
          {compact ? (
            <Sparkles size={16} />
          ) : (
            <SquareSplitHorizontal size={16} />
          )}{" "}
          {compact ? "Team assistant" : selected?.name || "Alex"}
          {!compact && (
            <span className="ac-identity-meta">
              <span className="ac-supervisor-label">
                {selected?.role === "Supervisor"
                  ? "AI supervisor"
                  : selected?.role || "AI supervisor"}
              </span>
              <span
                className="ac-availability"
                data-available={selected?.status === "active"}
              >
                {selected?.status === "active" ? "Ready to help" : "Paused"}
              </span>
            </span>
          )}
        </h2>
        <div className="ac-header-actions">
          <button
            type="button"
            className="ac-apps-button"
            onClick={() => {
              setAppSelection(null);
              setAppsOpen(true);
            }}
            aria-label="Open apps and connections"
          >
            <Plug size={14} /> Apps
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="New conversation"
            title="New conversation"
            disabled={pending || loading || !hasMessages}
            onClick={newConversation}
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
        <span className="ao-mini-persona" aria-hidden="true">
          {selected?.name.slice(0, 1) || "A"}
        </span>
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
        <ChatConversations
          saved={saved}
          agents={agents}
          currentId={conversation.id}
          disabled={pending || loading}
          onSelect={openConversation}
          onManage={manage}
          onNew={newConversation}
        />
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
              <span className="alex-signature" aria-hidden="true">
                a<span />
              </span>
            </span>
            <h3>
              {compact
                ? "How can I help with your agents?"
                : "What’s the goal today?"}
            </h3>
            <p>
              {!selected
                ? "Create your first agent to start a conversation."
                : selected.status === "paused"
                  ? "This agent is paused. Resume it on the Agents page to chat."
                  : compact
                    ? "Ask a question about your agent or refine its instructions."
                    : "Give me the goal. We’ll work through the details, bring in your team, and keep you in control."}
            </p>
            {selected && selected.status === "active" && !compact && (
              <div
                className="ac-starting-points"
                aria-label="Conversation starters"
              >
                {[
                  [
                    "Plan the work",
                    "Help me turn a goal into a clear plan for my AI team.",
                  ],
                  [
                    "Brief my team",
                    "Help me write a clear brief for my team. Ask me about the goal first.",
                  ],
                  [
                    "Explore connected apps",
                    "What can you help me do with my connected apps?",
                  ],
                ].map(([label, prompt]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => {
                      update({ input: prompt });
                      textarea.current?.focus();
                    }}
                  >
                    {label}
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
            )}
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
                <MarkdownMessage
                  text={message.content}
                  integration={!!message.receipts?.length}
                />
                {!!message.receipts?.length && (
                  <div className="ac-tool-results">
                    {message.receipts.map((receipt, index) => (
                      <UniversalToolResult
                        key={`${receipt.tool}-${index}`}
                        receipt={receipt}
                        onReply={
                          canSend
                            ? (text) => {
                                void send(false, text);
                              }
                            : undefined
                        }
                      />
                    ))}
                  </div>
                )}
                {!!message.apps?.length && (
                  <div
                    className="ac-app-cards"
                    aria-label="Recommended app connections"
                  >
                    {message.apps.map((app) => (
                      <button
                        type="button"
                        className="ac-app-card"
                        key={app.slug}
                        onClick={() => {
                          setAppSelection(app);
                          setAppsOpen(true);
                        }}
                        aria-label={`${app.connected ? "View" : "Connect"} ${app.name}`}
                      >
                        <AppLogo logo={app.logo} />
                        <span className="ac-app-card-copy">
                          <strong>{app.name}</strong>
                          <span>{app.reason || app.description}</span>
                          <small>
                            {app.connected ? (
                              <>
                                <Check size={12} /> Connected
                              </>
                            ) : app.noAuth ? (
                              "Explore app"
                            ) : (
                              <>
                                <Plug size={12} /> Connect app
                              </>
                            )}
                          </small>
                        </span>
                        <ChevronRight size={15} />
                      </button>
                    ))}
                  </div>
                )}
                {message.result && (
                  <details>
                    <summary>
                      <Code2 size={13} />
                      Technical details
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
            <span>
              {loading ? "Loading conversation" : activity || "Thinking"}
            </span>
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
      {connectionNotice && (
        <div className="ac-connection-notice" role="status">
          <Check size={16} />
          {connectionNotice}
        </div>
      )}
      {stopError && (
        <div className="ac-error" role="alert">
          {stopError}
          <button type="button" className="button" onClick={stopResponse}>
            Retry stop
          </button>
        </div>
      )}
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
      <div className="chat-usage">
        <button
          type="button"
          className="chat-usage-toggle"
          aria-expanded={usageOpen}
          aria-controls={usagePanelId}
          onClick={() => setUsageOpen((open) => !open)}
        >
          <ChevronRight size={14} aria-hidden="true" />
          {usageOpen ? "Hide allowance" : "Show allowance"}
        </button>
        <div id={usagePanelId} hidden={!usageOpen}>
          {usageOpen && <UsageVisibility state={usage} />}
        </div>
      </div>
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
          rows={1}
          maxLength={3000}
          value={conversation.input}
          disabled={!selected || selected.status !== "active"}
          placeholder={
            compact
              ? "Ask a question…"
              : `Give ${selected?.name || "Alex"} a goal or ask a question…`
          }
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
            <span>Gemini · Apps with Composio</span>
          </div>
          {pending && requestController.current ? (
            <button
              className="ac-send ac-stop"
              type="button"
              aria-label="Stop response"
              title="Stop response"
              onClick={stopResponse}
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              className="ac-send"
              type="submit"
              aria-label="Send message"
              disabled={
                !canSend ||
                !conversation.input.trim() ||
                usageBlocksTask(usage.data, "chat")
              }
            >
              <ArrowUp size={17} className="ac-send-arrow" />
            </button>
          )}
        </div>
      </form>
      <footer className="ac-footer">
        Private conversations. Actions follow your app permissions.
      </footer>
      <ChatIntegrations
        open={appsOpen}
        onOpenChange={setAppsOpen}
        initialApp={appSelection}
        onConnected={handleConnected}
      />
    </section>
  );
}
