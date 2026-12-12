"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  Blocks,
  Check,
  ChevronRight,
  Code2,
  Compass,
  Copy,
  Gauge,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Plug,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareSplitHorizontal,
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
import { ChatConversations, ChatThreadRail } from "./chat-conversations";
import { UniversalToolResult } from "./universal-tool-result";
import { AlexAvatar } from "./alex-avatar";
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

function formatAppLabel(slug: string): string {
  const known: Record<string, string> = {
    gmail: "Gmail",
    googledrive: "Google Drive",
    google_drive: "Google Drive",
    googlecalendar: "Google Calendar",
    google_calendar: "Google Calendar",
    zoho_books: "Zoho Books",
    zoho_crm: "Zoho CRM",
    monday: "Monday.com",
    slack: "Slack",
    notion: "Notion",
    github: "GitHub",
    hubspot: "HubSpot",
    stripe: "Stripe",
  };
  const key = slug.toLowerCase().trim();
  if (known[key]) return known[key];
  return slug
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const STARTERS = [
  {
    id: "plan",
    icon: Compass,
    title: "Turn a goal into a plan",
    summary: "Break an outcome into clear steps and assign ownership.",
    prompt: "Help me turn a goal into a clear plan for my AI team.",
  },
  {
    id: "brief",
    icon: SlidersHorizontal,
    title: "Give your team direction",
    summary: "Shape responsibilities and boundaries for a specialist.",
    prompt:
      "Help me write a clear brief for my team. Ask me about the goal first.",
  },
  {
    id: "apps",
    icon: Blocks,
    title: "Put your apps to work",
    summary: "Check what connected accounts are ready and actionable.",
    prompt: "What can you help me do with my connected apps?",
  },
] as const;

export function AgentChat({
  agents,
  geminiEnabled,
  compact = false,
  studio = false,
  embedded = false,
  viewerName,
  businessName,
  onClose,
  onCreate,
  agentId,
  onAgentChange,
}: {
  agents: Agent[];
  geminiEnabled: boolean;
  compact?: boolean;
  studio?: boolean;
  embedded?: boolean;
  viewerName?: string;
  businessName?: string;
  onClose?: () => void;
  onCreate?: () => void;
  agentId?: string;
  onAgentChange?: (id: string) => void;
}) {
  const isStudio = studio && !compact;
  const usage = useWorkspaceUsage();
  const [usageOpen, setUsageOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(!embedded);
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
  const [manageRequest, setManageRequest] = useState<{
    key: number;
    conversation: SavedConversation;
    operation: "rename" | "delete";
  } | null>(null);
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
  const [contextOpen, setContextOpen] = useState(false);
  const [contextQuery, setContextQuery] = useState("");
  const [contextApps, setContextApps] = useState<
    { slug: string; name: string; logo?: string }[]
  >([]);
  const [contextCatalog, setContextCatalog] = useState<{
    loading: boolean;
    loaded: boolean;
    error: string;
    connected: {
      slug: string;
      name: string;
      description: string;
      logo: string;
    }[];
  }>({ loading: false, loaded: false, error: "", connected: [] });
  const contextPopoverRef = useRef<HTMLDivElement>(null);
  const contextButtonRef = useRef<HTMLButtonElement>(null);
  const loadContextCatalog = useCallback(async (force = false) => {
    setContextCatalog((prev) => {
      if (prev.loading || (prev.loaded && !force)) return prev;
      return { ...prev, loading: true, error: "" };
    });
    try {
      const response = await chatFetch("/api/integrations");
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not load connected apps.");
      const connectedSlugs = new Set<string>(
        Array.isArray(result.connected) ? result.connected : [],
      );
      const catalogApps = Array.isArray(result.apps) ? result.apps : [];
      const seen = new Set<string>();
      const connectedList: {
        slug: string;
        name: string;
        description: string;
        logo: string;
      }[] = [];
      for (const app of catalogApps) {
        if (connectedSlugs.has(app.slug) || app.noAuth) {
          seen.add(app.slug);
          connectedList.push({
            slug: app.slug,
            name: app.name || formatAppLabel(app.slug),
            description: app.description || "",
            logo: app.logo || "",
          });
        }
      }
      for (const slug of connectedSlugs) {
        if (!seen.has(slug)) {
          connectedList.push({
            slug,
            name: formatAppLabel(slug),
            description: "Connected workspace integration",
            logo: "",
          });
        }
      }
      setContextCatalog({
        loading: false,
        loaded: true,
        error: "",
        connected: connectedList,
      });
    } catch (e) {
      setContextCatalog((prev) => ({
        ...prev,
        loading: false,
        error:
          e instanceof Error ? e.message : "Could not load connected apps.",
      }));
    }
  }, []);
  const toggleContextApp = useCallback(
    (app: { slug: string; name: string; logo?: string }) => {
      setContextApps((previous) =>
        previous.some((item) => item.slug === app.slug)
          ? previous.filter((item) => item.slug !== app.slug)
          : [...previous, app],
      );
    },
    [],
  );
  useEffect(() => {
    if (!contextOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setContextOpen(false);
    }
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (
        contextPopoverRef.current?.contains(target) ||
        contextButtonRef.current?.contains(target)
      ) {
        return;
      }
      setContextOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [contextOpen]);
  const handleConnected = useCallback(
    (slug: string, name: string) => {
      setConnectionNotice(
        `${name} connected. Ask your agent to explore its capabilities.`,
      );
      setContextCatalog((prev) => ({ ...prev, loaded: false }));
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
    },
    [],
  );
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
    field.style.height = `${Math.min(field.scrollHeight, isStudio ? 156 : 112)}px`;
  }, [conversation.input, key, isStudio]);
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
  function updateExecutionMessage(id: string, content: string) {
    setConversations((previous) => {
      const thread = previous[key];
      if (
        thread?.id !== conversation.id ||
        !thread.messages.some(
          (message) => message.id === id && message.content !== content,
        )
      )
        return previous;
      return {
        ...previous,
        [key]: {
          ...thread,
          messages: thread.messages.map((message) =>
            message.id === id ? { ...message, content } : message,
          ),
        },
      };
    });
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
        await refreshSaved();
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
    const rawInput = retry
      ? conversation.retry?.input
      : (suppliedInput ?? conversation.input.trim());
    if (
      !canSend ||
      !rawInput ||
      inFlight.current ||
      (!retry && usageBlocksTask(usage.data, "chat"))
    )
      return;
    const attached = retry || suppliedInput ? [] : contextApps;
    const input =
      attached.length > 0
        ? (() => {
            const prefix = `Focus on these connected apps: ${attached
              .map((a) => `${a.name} (${a.slug})`)
              .join(", ")}.\n\n`;
            const maxBody = Math.max(120, 3000 - prefix.length);
            return `${prefix}${rawInput.slice(0, maxBody)}`;
          })()
        : rawInput;
    if (attached.length > 0) {
      setContextApps([]);
    }
    setContextOpen(false);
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

  const firstName = viewerName?.trim().split(/\s+/)[0] || "";
  const roleLabel =
    selected?.role === "Supervisor"
      ? "AI supervisor"
      : selected?.role || "AI supervisor";
  const agentStatus: "active" | "thinking" | "paused" = pending
    ? "thinking"
    : selected?.status === "active"
      ? "active"
      : "paused";

  const copyMessage = async (
    event: React.MouseEvent<HTMLButtonElement>,
    text: string,
  ) => {
    const button = event.currentTarget;
    const span = button.querySelector("span");
    try {
      await navigator.clipboard.writeText(text);
      if (span) span.textContent = "Copied";
      window.setTimeout(() => {
        if (span) span.textContent = "Copy";
      }, 2000);
    } catch {
      if (span) span.textContent = "Unavailable";
    }
  };

  const renderContextPopover = () => {
    const seeded = new Map<
      string,
      { slug: string; name: string; description: string; logo: string }
    >();
    for (const item of contextCatalog.connected) {
      seeded.set(item.slug, item);
    }
    for (const msg of conversation.messages) {
      for (const app of msg.apps || []) {
        if ((app.connected || app.noAuth) && !seeded.has(app.slug)) {
          seeded.set(app.slug, {
            slug: app.slug,
            name: app.name,
            description: app.reason || app.description,
            logo: app.logo,
          });
        }
      }
      for (const r of msg.receipts || []) {
        if (r.toolkit && !seeded.has(r.toolkit)) {
          seeded.set(r.toolkit, {
            slug: r.toolkit,
            name: formatAppLabel(r.toolkit),
            description: "Connected workspace integration",
            logo: r.logo || "",
          });
        }
      }
    }
    const allConnected = [...seeded.values()];
    const filtered = allConnected.filter((app) =>
      `${app.name} ${app.slug} ${app.description}`
        .toLowerCase()
        .includes(contextQuery.toLowerCase().trim()),
    );
    return (
      <div
        ref={contextPopoverRef}
        className="alex-context-popover"
        role="dialog"
        aria-label="Choose apps for message context"
      >
        <div className="alex-context-popover-head">
          <div>
            <strong>App context</strong>
            <span>
              Attach connected apps so {selected?.name || "Alex"} focuses on them
            </span>
          </div>
          <button
            type="button"
            className="alex-context-close"
            aria-label="Close app context picker"
            onClick={() => setContextOpen(false)}
          >
            <X size={14} />
          </button>
        </div>
        <div className="alex-context-search">
          <Search size={13} aria-hidden="true" />
          <input
            aria-label="Filter connected apps"
            placeholder="Filter connected apps…"
            value={contextQuery}
            onChange={(e) => setContextQuery(e.target.value)}
            autoFocus
          />
        </div>
        <div className="alex-context-list">
          {filtered.map((app) => {
            const active = contextApps.some((a) => a.slug === app.slug);
            return (
              <button
                key={app.slug}
                type="button"
                className={`alex-context-option ${active ? "is-selected" : ""}`}
                aria-pressed={active}
                onClick={() =>
                  toggleContextApp({
                    slug: app.slug,
                    name: app.name,
                    logo: app.logo,
                  })
                }
              >
                <span className="alex-context-opt-icon">
                  {app.logo && app.logo.startsWith("https://") ? (
                    <img src={app.logo} alt="" />
                  ) : (
                    <Plug size={13} />
                  )}
                </span>
                <span className="alex-context-opt-copy">
                  <strong>{app.name}</strong>
                  {app.description && <small>{app.description}</small>}
                </span>
                <span className="alex-context-opt-state">
                  {active ? (
                    <>
                      <Check size={12} /> Attached
                    </>
                  ) : (
                    "Attach"
                  )}
                </span>
              </button>
            );
          })}
          {contextCatalog.loading && filtered.length === 0 && (
            <p className="alex-context-status" role="status">
              <Loader2 size={13} className="w-spin" /> Loading connected apps…
            </p>
          )}
          {!contextCatalog.loading &&
            filtered.length === 0 &&
            !contextCatalog.error && (
              <p className="alex-context-status">
                {contextQuery
                  ? "No connected apps match that search."
                  : "No connected apps found yet. Connect an integration below."}
              </p>
            )}
          {contextCatalog.error && (
            <div className="alex-context-error">
              <span>{contextCatalog.error}</span>
              <button
                type="button"
                onClick={() => void loadContextCatalog(true)}
              >
                Retry
              </button>
            </div>
          )}
        </div>
        <div className="alex-context-popover-foot">
          <button
            type="button"
            className="alex-context-browse"
            onClick={() => {
              setContextOpen(false);
              setAppSelection(null);
              setAppsOpen(true);
            }}
          >
            <Plug size={12} />
            <span>Browse or connect more apps…</span>
          </button>
          {contextApps.length > 0 && (
            <button
              type="button"
              className="alex-context-done"
              onClick={() => setContextOpen(false)}
            >
              Done ({contextApps.length})
            </button>
          )}
        </div>
      </div>
    );
  };

  if (isStudio) {
    return (
      <section
        className={`agent-chat alex-studio ${embedded ? "is-embedded" : ""}`}
        data-rail={!embedded && railOpen ? "open" : "closed"}
        data-ready={geminiEnabled ? "live" : "standby"}
        aria-busy={pending}
        aria-label={`Talk to ${selected?.name || "Alex"}`}
      >
        {!embedded && <div className="alex-ambient" aria-hidden="true" />}

        {!embedded && (
        <aside className="alex-rail" aria-label="Employee context and history">
          <div className="alex-persona-card">
            <div className="alex-persona-top">
              <AlexAvatar
                name={selected?.name}
                role={selected?.role}
                size={48}
                status={agentStatus}
                priority
              />
              <div className="alex-persona-meta">
                <div className="alex-persona-name-row">
                  <label className="sr-only" htmlFor={`${inputId}-agent`}>
                    Chat with agent
                  </label>
                  <select
                    id={`${inputId}-agent`}
                    className="alex-agent-select"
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
                </div>
                <span className="alex-persona-role">
                  {roleLabel}
                  {businessName ? ` · ${businessName}` : ""}
                </span>
              </div>
            </div>
            <div className="alex-persona-presence">
              <span
                className="alex-presence-pill"
                data-state={agentStatus}
              >
                <span className="alex-presence-dot" />
                {pending
                  ? activity || "Working…"
                  : selected?.status === "active"
                    ? "On duty"
                    : "Paused"}
              </span>
              {pending && (
                <span className="alex-cadence-bars" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </div>
          </div>

          <ChatThreadRail
            saved={saved}
            agents={agents}
            currentId={conversation.id}
            disabled={pending || loading}
            onSelect={openConversation}
            onNew={newConversation}
            onRequestManage={(target, operation) =>
              setManageRequest({
                key: Date.now(),
                conversation: target,
                operation,
              })
            }
          />

          <div className="alex-rail-footer">
            <button
              type="button"
              className="alex-rail-chip"
              onClick={() => {
                setAppSelection(null);
                setAppsOpen(true);
              }}
            >
              <Plug size={14} />
              <span>Connected apps</span>
            </button>
            <button
              type="button"
              className="alex-rail-chip"
              aria-expanded={usageOpen}
              onClick={() => setUsageOpen((open) => !open)}
            >
              <Gauge size={14} />
              <span>Allowance</span>
            </button>
          </div>
        </aside>
        )}

        <div className="alex-stage">
          <header className="alex-stage-bar">
            <div className="alex-stage-left">
              {!embedded && (
                <button
                  type="button"
                  className="alex-rail-toggle"
                  aria-label={railOpen ? "Hide conversation rail" : "Show conversation rail"}
                  aria-expanded={railOpen}
                  onClick={() => setRailOpen((v) => !v)}
                >
                  {railOpen ? (
                    <PanelLeftClose size={16} />
                  ) : (
                    <PanelLeftOpen size={16} />
                  )}
                </button>
              )}

              {!embedded && (
                <div
                  className={`alex-collapsed-identity ${railOpen ? "mobile-only" : ""}`}
                >
                  <AlexAvatar
                    name={selected?.name}
                    role={selected?.role}
                    size={28}
                    status={agentStatus}
                  />
                  {agents.length > 1 ? (
                    <select
                      aria-label="Switch teammate"
                      className="alex-header-agent-select"
                      value={selected?.id || ""}
                      disabled={pending || loading || !agents.length}
                      onChange={(event) => {
                        setSelectedId(event.target.value);
                        onAgentChange?.(event.target.value);
                      }}
                    >
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span>{selected?.name || "Alex"}</span>
                  )}
                </div>
              )}

              <ChatConversations
                saved={saved}
                agents={agents}
                currentId={conversation.id}
                disabled={pending || loading}
                onSelect={openConversation}
                onManage={manage}
                onNew={newConversation}
                manageRequest={manageRequest}
                compactTrigger={!embedded && railOpen}
              />
            </div>

            <div className="alex-stage-right">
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
            </div>
          </header>

          <div
            key={`${key}-${conversationVersion}`}
            className="ac-body alex-thread-scroll"
            role="log"
            aria-label="Conversation messages"
            aria-live="polite"
            aria-relevant="additions"
          >
            {!hasMessages ? (
              <div className="ac-welcome alex-welcome-studio">
                <div className="alex-hero-presence">
                  <div className="alex-portrait-halo">
                    <AlexAvatar
                      name={selected?.name}
                      role={selected?.role}
                      size={84}
                      priority
                    />
                  </div>
                  <div className="alex-hero-copy">
                    <span className="alex-hero-kicker">
                      <span
                        className={`alex-kicker-dot ${selected?.status === "active" ? "is-on" : ""}`}
                      />
                      {selected?.name || "Alex"} ·{" "}
                      {selected?.role === "Supervisor"
                        ? "AI Chief of Staff"
                        : roleLabel}
                    </span>
                    <h3>
                      {!selected
                        ? "Build your first AI employee."
                        : embedded
                          ? `How can ${selected.name} help today?`
                          : firstName
                            ? `What are we moving forward, ${firstName}?`
                            : "What are we moving forward today?"}
                    </h3>
                    <p>
                      {!selected
                        ? "Create an employee to assign work and coordinate connected tools."
                        : selected.status === "paused"
                          ? "This employee is currently paused. Resume them in Employees to start a conversation."
                          : embedded && selected.instructions
                            ? selected.instructions
                            : "Give me an outcome, a customer thread, or a recurring task. I’ll coordinate your team and pause for sign-off before anything external runs."}
                    </p>
                  </div>
                </div>

                {selected && selected.status === "active" && (
                  <div
                    className="alex-brief-tray"
                    aria-label="Conversation starters"
                  >
                    {STARTERS.map(({ id, icon: Icon, title, summary, prompt }) => (
                      <button
                        key={id}
                        type="button"
                        className="alex-brief-row"
                        onClick={() => {
                          update({ input: prompt });
                          textarea.current?.focus();
                        }}
                      >
                        <span className="alex-brief-icon" aria-hidden="true">
                          <Icon size={17} />
                        </span>
                        <span className="alex-brief-text">
                          <strong>{title}</strong>
                          <span>{summary}</span>
                        </span>
                        <ArrowUpRight size={16} className="alex-brief-arrow" />
                      </button>
                    ))}
                  </div>
                )}

                {!selected && onCreate && (
                  <button className="button primary" onClick={onCreate}>
                    <Plus size={15} />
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
                          <AlexAvatar
                            name={selected?.name}
                            role={selected?.role}
                            size={28}
                          />
                          <span className="alex-msg-author">
                            {selected?.name || "Alex"}
                          </span>
                          <span className="alex-msg-role">{roleLabel}</span>
                        </>
                      ) : (
                        <span>{firstName || "You"}</span>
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
                            key={
                              receipt.approval?.token ||
                              `${receipt.tool}-${index}`
                            }
                            onExecutionMessage={(text) =>
                              updateExecutionMessage(message.id, text)
                            }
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
                    <div className="ac-message-foot">
                      <button
                        type="button"
                        className="ac-copy"
                        aria-label={`Copy ${message.role} message`}
                        onClick={(e) => void copyMessage(e, message.content)}
                      >
                        <Copy size={12} />
                        <span>Copy</span>
                      </button>
                      {message.result && (
                        <details className="alex-tech-inline">
                          <summary>
                            <Code2 size={12} />
                            <span>Run details</span>
                            <ChevronRight size={11} />
                          </summary>
                          <pre>
                            {JSON.stringify(message.result.decision, null, 2)}
                          </pre>
                          <span className="ac-model">
                            {message.result.model}
                          </span>
                        </details>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}

            {(pending || loading) && (
              <div className="ac-thinking alex-thinking-bar" role="status">
                <AlexAvatar
                  name={selected?.name}
                  role={selected?.role}
                  size={28}
                  status="thinking"
                />
                <span className="alex-thinking-copy">
                  {loading ? "Loading conversation" : activity || "Thinking"}
                </span>
                <span className="alex-cadence-bars" aria-hidden="true">
                  <i />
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

          <div className="alex-composer-region">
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

            <div
              id={usagePanelId}
              className="alex-usage-drawer"
              hidden={!usageOpen}
            >
              {usageOpen && <UsageVisibility state={usage} />}
            </div>

            {contextOpen && renderContextPopover()}

            <form
              className="ac-composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              {contextApps.length > 0 && (
                <div
                  className="alex-context-chips"
                  role="list"
                  aria-label="Attached app context"
                >
                  <span className="alex-context-prefix">Context</span>
                  {contextApps.map((app) => (
                    <span
                      key={app.slug}
                      className="alex-context-chip"
                      role="listitem"
                    >
                      {app.logo && app.logo.startsWith("https://") ? (
                        <img src={app.logo} alt="" className="alex-chip-logo" />
                      ) : (
                        <Plug size={11} aria-hidden="true" />
                      )}
                      <span>{app.name}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${app.name} context`}
                        onClick={() => toggleContextApp(app)}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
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
                placeholder={`Brief ${selected?.name || "Alex"} on a task, workflow, or customer inquiry…`}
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
                <div className="alex-toolbar-left">
                  <button
                    ref={contextButtonRef}
                    type="button"
                    className={`ac-context-control ${
                      contextApps.length > 0 ? "has-context" : ""
                    }`}
                    aria-expanded={contextOpen}
                    onClick={() => {
                      const next = !contextOpen;
                      setContextOpen(next);
                      if (next) {
                        setUsageOpen(false);
                        setContextQuery("");
                        void loadContextCatalog();
                      }
                    }}
                  >
                    <Plug size={14} />
                    <span>
                      {contextApps.length > 0
                        ? `App context (${contextApps.length})`
                        : "Add app context"}
                    </span>
                  </button>
                  {onCreate && (
                    <button
                      className="alex-toolbar-plus"
                      type="button"
                      aria-label="Create agent"
                      title="Create agent"
                      onClick={onCreate}
                    >
                      <Plus size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="chat-usage-toggle"
                    aria-expanded={usageOpen}
                    aria-controls={usagePanelId}
                    onClick={() => setUsageOpen((open) => !open)}
                  >
                    <Gauge size={13} aria-hidden="true" />
                    <span>{usageOpen ? "Hide allowance" : "Allowance"}</span>
                  </button>
                </div>
                <div className="alex-toolbar-right">
                  <span className="alex-key-hint" aria-hidden="true">
                    Enter to send
                  </span>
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
              </div>
            </form>
            <footer className="ac-footer">
              Private workspace conversation · Actions follow your app
              permissions
            </footer>
          </div>
        </div>

        <ChatIntegrations
          open={appsOpen}
          onOpenChange={setAppsOpen}
          initialApp={appSelection}
          onConnected={handleConnected}
          attachedSlugs={contextApps.map((a) => a.slug)}
          onToggleContext={toggleContextApp}
        />
      </section>
    );
  }

  return (
    <section
      className={`agent-chat ${compact ? "agent-chat-compact" : ""}`}
      aria-busy={pending}
      aria-label={compact ? "Workspace assistant" : "Agent conversation"}
    >
      <header className="ac-header">
        {!compact && (
          <AlexAvatar
            name={selected?.name}
            role={selected?.role}
            size={44}
            status={agentStatus}
          />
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
              <span className="ac-supervisor-label">{roleLabel}</span>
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
        <AlexAvatar
          name={selected?.name}
          role={selected?.role}
          size={28}
        />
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
            <div className="ac-welcome-intro">
              <span className="ac-welcome-icon">
                <AlexAvatar
                  name={selected?.name}
                  role={selected?.role}
                  size={68}
                  status={agentStatus}
                />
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
            </div>
            {selected && selected.status === "active" && !compact && (
              <div
                className="ac-starting-points"
                aria-label="Conversation starters"
              >
                {STARTERS.map(({ icon: Icon, title, prompt }) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      update({ input: prompt });
                      textarea.current?.focus();
                    }}
                  >
                    <span className="ac-starter-symbol">
                      <Icon size={18} />
                    </span>
                    <strong>{title}</strong>
                    <span>{prompt}</span>
                    <ChevronRight size={16} />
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
                      <AlexAvatar
                        name={selected?.name}
                        role={selected?.role}
                        size={24}
                      />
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
                        key={
                          receipt.approval?.token || `${receipt.tool}-${index}`
                        }
                        onExecutionMessage={(text) =>
                          updateExecutionMessage(message.id, text)
                        }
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
                <button
                  type="button"
                  className="ac-copy"
                  aria-label={`Copy ${message.role} message`}
                  onClick={(e) => void copyMessage(e, message.content)}
                >
                  <span>Copy message</span>
                </button>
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
      {contextOpen && renderContextPopover()}
      <form
        className="ac-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {contextApps.length > 0 && (
          <div
            className="alex-context-chips"
            role="list"
            aria-label="Attached app context"
          >
            <span className="alex-context-prefix">Context</span>
            {contextApps.map((app) => (
              <span key={app.slug} className="alex-context-chip" role="listitem">
                <Plug size={11} aria-hidden="true" />
                <span>{app.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${app.name} context`}
                  onClick={() => toggleContextApp(app)}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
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
            <button
              ref={contextButtonRef}
              type="button"
              className={`ac-context-control ${
                contextApps.length > 0 ? "has-context" : ""
              }`}
              aria-expanded={contextOpen}
              onClick={() => {
                const next = !contextOpen;
                setContextOpen(next);
                if (next) {
                  setUsageOpen(false);
                  setContextQuery("");
                  void loadContextCatalog();
                }
              }}
              title="Attach connected apps as context or connect new apps"
            >
              <Plug size={15} />{" "}
              {contextApps.length > 0
                ? `App context (${contextApps.length})`
                : "Add app context"}
            </button>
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
        attachedSlugs={contextApps.map((a) => a.slug)}
        onToggleContext={toggleContextApp}
      />
    </section>
  );
}
