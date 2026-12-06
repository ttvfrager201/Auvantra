"use client";

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  History,
  Search,
  MessageSquare,
  Pencil,
  Trash2,
  X,
  Plus,
  Loader2,
  Check,
  PenSquare,
} from "lucide-react";
import type { SavedConversation } from "@/lib/chat-schema";
import type { Agent } from "@/lib/types";

function dateGroup(value: string) {
  const date = new Date(value);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (date >= today) return "Today";
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date >= yesterday) return "Yesterday";
  const week = new Date(today);
  week.setDate(week.getDate() - 7);
  return date >= week ? "Previous 7 days" : "Older conversations";
}

function shortDateOrTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (date >= today) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

const GROUPS = [
  "Today",
  "Yesterday",
  "Previous 7 days",
  "Older conversations",
] as const;

export function ChatThreadRail({
  saved,
  agents,
  currentId,
  disabled,
  onSelect,
  onNew,
  onRequestManage,
}: {
  saved: SavedConversation[];
  agents: Agent[];
  currentId: string;
  disabled: boolean;
  onSelect: (conversation: SavedConversation) => Promise<void>;
  onNew: () => void;
  onRequestManage: (
    conversation: SavedConversation,
    operation: "rename" | "delete",
  ) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const matches = saved.filter(
    (c) =>
      (filter === "all" || c.agent_id === filter) &&
      `${c.title} ${agents.find((a) => a.id === c.agent_id)?.name || ""}`
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );

  return (
    <div className="alex-thread-rail">
      <div className="alex-rail-controls">
        <button
          type="button"
          className="alex-new-brief-btn"
          disabled={disabled}
          onClick={onNew}
        >
          <PenSquare size={15} />
          <span>New chat</span>
        </button>
        <div className="alex-rail-search">
          <Search size={14} aria-hidden="true" />
          <input
            aria-label="Filter recent threads"
            placeholder="Search threads…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="alex-rail-clear"
              aria-label="Clear search"
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
        {agents.length > 1 &&
          (agents.length <= 4 ? (
            <div
              className="alex-rail-filter-pills"
              role="group"
              aria-label="Filter threads by employee"
            >
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => setFilter("all")}
              >
                All
              </button>
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={filter === a.id}
                  onClick={() => setFilter(a.id)}
                >
                  {a.name}
                </button>
              ))}
            </div>
          ) : (
            <select
              className="alex-rail-agent-filter"
              aria-label="Filter threads by employee"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">All teammates</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          ))}
      </div>

      <nav className="alex-rail-threads" aria-label="Recent conversations">
        {matches.length ? (
          GROUPS.map((group) => {
            const rows = matches.filter(
              (c) => dateGroup(c.updated_at) === group,
            );
            return rows.length ? (
              <section key={group} className="alex-thread-group">
                <h3>{group}</h3>
                {rows.map((c) => {
                  const active = c.id === currentId;
                  const agentName =
                    agents.find((a) => a.id === c.agent_id)?.name || "Alex";
                  return (
                    <div
                      key={c.id}
                      className={`alex-thread-item ${active ? "is-current" : ""}`}
                    >
                      <button
                        type="button"
                        className="alex-thread-open"
                        disabled={disabled}
                        aria-current={active ? "true" : undefined}
                        onClick={() => void onSelect(c)}
                      >
                        <span className="alex-thread-title">{c.title}</span>
                        <span className="alex-thread-meta">
                          <span>{agentName}</span>
                          <time dateTime={c.updated_at}>
                            {shortDateOrTime(c.updated_at)}
                          </time>
                        </span>
                      </button>
                      <div className="alex-thread-actions">
                        <button
                          type="button"
                          className="alex-thread-action"
                          aria-label={`Rename ${c.title}`}
                          disabled={disabled}
                          onClick={() => onRequestManage(c, "rename")}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="alex-thread-action is-delete"
                          aria-label={`Delete ${c.title}`}
                          disabled={disabled}
                          onClick={() => onRequestManage(c, "delete")}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            ) : null;
          })
        ) : (
          <div className="alex-thread-empty">
            <p>
              {query || filter !== "all"
                ? "No threads match this filter."
                : "Your conversations with Alex will live here cleanly for quick resumption."}
            </p>
          </div>
        )}
      </nav>
    </div>
  );
}

export function ChatConversations({
  saved,
  agents,
  currentId,
  disabled,
  onSelect,
  onManage,
  onNew,
  manageRequest,
  compactTrigger = false,
}: {
  saved: SavedConversation[];
  agents: Agent[];
  currentId: string;
  disabled: boolean;
  onSelect: (conversation: SavedConversation) => Promise<void>;
  onManage: (
    conversation: SavedConversation,
    operation: "rename" | "delete",
    title?: string,
  ) => Promise<void>;
  onNew: () => void;
  manageRequest?: {
    key: number;
    conversation: SavedConversation;
    operation: "rename" | "delete";
  } | null;
  compactTrigger?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [edit, setEdit] = useState<{
    conversation: SavedConversation;
    operation: "rename" | "delete";
  } | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!manageRequest) return;
    setOpen(false);
    setError("");
    setTitle(manageRequest.conversation.title);
    setEdit({
      conversation: manageRequest.conversation,
      operation: manageRequest.operation,
    });
  }, [manageRequest]);

  const current = saved.find((c) => c.id === currentId);
  const matches = saved.filter(
    (c) =>
      (filter === "all" || c.agent_id === filter) &&
      `${c.title} ${agents.find((a) => a.id === c.agent_id)?.name || ""}`
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );

  function begin(
    conversation: SavedConversation,
    operation: "rename" | "delete",
  ) {
    setOpen(false);
    setError("");
    setTitle(conversation.title);
    setEdit({ conversation, operation });
  }
  async function select(conversation: SavedConversation) {
    setBusy(true);
    setError("");
    try {
      await onSelect(conversation);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open conversation.");
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!edit || busy || (edit.operation === "rename" && !title.trim())) return;
    setBusy(true);
    setError("");
    try {
      await onManage(edit.conversation, edit.operation, title.trim());
      setEdit(null);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not update conversation.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="ac-conversation-controls">
      <button
        type="button"
        className={`ac-history-trigger ${compactTrigger ? "is-subtle" : ""}`}
        disabled={disabled}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
        aria-label="Browse conversation history"
      >
        <History size={15} />
        <span>{current?.title || (compactTrigger ? "History" : "Chat history")}</span>
      </button>
      {current && (
        <>
          <button
            type="button"
            className="icon-button"
            aria-label="Rename conversation"
            title="Rename conversation"
            disabled={disabled}
            onClick={() => begin(current, "rename")}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            className="icon-button ac-delete-button"
            aria-label="Delete conversation"
            title="Delete conversation"
            disabled={disabled}
            onClick={() => begin(current, "delete")}
          >
            <Trash2 size={15} />
          </button>
        </>
      )}
      <Dialog.Root
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ac-dialog-overlay" />
          <Dialog.Content className="ac-dialog ac-history-dialog">
            <header>
              <div>
                <Dialog.Title>Conversations</Dialog.Title>
                <Dialog.Description>
                  Search threads with Alex and pick up right where you left off.
                </Dialog.Description>
              </div>
              <Dialog.Close
                className="ac-dialog-close"
                aria-label="Close history"
                disabled={busy}
              >
                <X size={18} />
              </Dialog.Close>
            </header>
            <div className="ac-history-tools">
              <label className="ac-history-search">
                <Search size={16} />
                <input
                  aria-label="Search conversations"
                  placeholder="Search chats or agents…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <select
                aria-label="Filter history by agent"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">All agents</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              className="ac-history-new"
              type="button"
              disabled={busy || disabled}
              onClick={() => {
                onNew();
                setOpen(false);
              }}
            >
              <Plus size={15} />
              New conversation
            </button>
            {error && (
              <p className="ac-dialog-error" role="alert">
                {error}
              </p>
            )}
            <div className="ac-history-list" aria-busy={busy}>
              {matches.length ? (
                GROUPS.map((group) => {
                  const rows = matches.filter(
                    (c) => dateGroup(c.updated_at) === group,
                  );
                  return rows.length ? (
                    <section key={group}>
                      <h3>{group}</h3>
                      {rows.map((c) => (
                        <div
                          key={c.id}
                          className={`ac-history-item ${c.id === currentId ? "is-current" : ""}`}
                        >
                          <button
                            type="button"
                            className="ac-history-open"
                            disabled={busy || disabled}
                            aria-current={
                              c.id === currentId ? "true" : undefined
                            }
                            onClick={() => void select(c)}
                          >
                            <MessageSquare size={16} />
                            <span>
                              <strong>{c.title}</strong>
                              <small>
                                {agents.find((a) => a.id === c.agent_id)
                                  ?.name || "Agent"}{" "}
                                · {shortDateOrTime(c.updated_at)}
                              </small>
                            </span>
                            {c.id === currentId && <Check size={15} />}
                          </button>
                          <button
                            type="button"
                            className="ac-history-row-action"
                            aria-label={`Rename ${c.title}`}
                            disabled={busy || disabled}
                            onClick={() => begin(c, "rename")}
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            className="ac-history-row-action ac-delete-button"
                            aria-label={`Delete ${c.title}`}
                            disabled={busy || disabled}
                            onClick={() => begin(c, "delete")}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      ))}
                    </section>
                  ) : null;
                })
              ) : (
                <div className="ac-history-empty">
                  <MessageSquare size={24} />
                  <strong>
                    {query || filter !== "all"
                      ? "No matching conversations"
                      : "Your conversations will appear here"}
                  </strong>
                  <span>
                    {query || filter !== "all"
                      ? "Try another search or agent."
                      : "Start a chat with Alex and it will save here automatically."}
                  </span>
                </div>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root
        open={!!edit}
        onOpenChange={(value) => {
          if (!value && !busy) setEdit(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ac-dialog-overlay" />
          <Dialog.Content
            className="ac-dialog ac-manage-dialog"
            onEscapeKeyDown={(e) => {
              if (busy) e.preventDefault();
            }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <header>
                <div>
                  <Dialog.Title>
                    {edit?.operation === "delete"
                      ? "Delete conversation?"
                      : "Rename conversation"}
                  </Dialog.Title>
                  <Dialog.Description>
                    {edit?.operation === "delete"
                      ? `“${edit.conversation.title}” and its messages will be permanently deleted. This cannot be undone.`
                      : "Give this conversation a clear title so you can find it later."}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="ac-dialog-close"
                  aria-label="Close dialog"
                  disabled={busy}
                >
                  <X size={18} />
                </Dialog.Close>
              </header>
              {edit?.operation === "rename" && (
                <label className="ac-rename-label">
                  Conversation name
                  <input
                    autoComplete="off"
                    autoFocus
                    maxLength={100}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    disabled={busy}
                  />
                </label>
              )}
              {error && (
                <p className="ac-dialog-error" role="alert">
                  {error}
                </p>
              )}
              <footer>
                <button
                  type="button"
                  className="ac-dialog-cancel"
                  disabled={busy}
                  onClick={() => setEdit(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={
                    edit?.operation === "delete"
                      ? "ac-confirm-delete"
                      : "ac-confirm-save"
                  }
                  disabled={
                    busy || (edit?.operation === "rename" && !title.trim())
                  }
                >
                  {busy ? (
                    <Loader2 size={15} className="w-spin" />
                  ) : edit?.operation === "delete" ? (
                    <Trash2 size={15} />
                  ) : (
                    <Check size={15} />
                  )}{" "}
                  {edit?.operation === "delete"
                    ? "Delete conversation"
                    : "Save name"}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
