"use client";

import { useState } from "react";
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
export function ChatConversations({
  saved,
  agents,
  currentId,
  disabled,
  onSelect,
  onManage,
  onNew,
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
  const current = saved.find((c) => c.id === currentId);
  const matches = saved.filter(
    (c) =>
      (filter === "all" || c.agent_id === filter) &&
      `${c.title} ${agents.find((a) => a.id === c.agent_id)?.name || ""}`
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );
  const groups = [
    "Today",
    "Yesterday",
    "Previous 7 days",
    "Older conversations",
  ];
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
        className="ac-history-trigger"
        disabled={disabled}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
        aria-label="Browse conversation history"
      >
        <History size={17} />
        <span>{current?.title || "Chat history"}</span>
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
            <Pencil size={16} />
          </button>
          <button
            type="button"
            className="icon-button ac-delete-button"
            aria-label="Delete conversation"
            title="Delete conversation"
            disabled={disabled}
            onClick={() => begin(current, "delete")}
          >
            <Trash2 size={17} />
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
                <Dialog.Title>Chat history</Dialog.Title>
                <Dialog.Description>
                  Find a past conversation and pick up where you left off.
                </Dialog.Description>
              </div>
              <Dialog.Close
                className="ac-dialog-close"
                aria-label="Close history"
                disabled={busy}
              >
                <X size={19} />
              </Dialog.Close>
            </header>
            <div className="ac-history-tools">
              <label className="ac-history-search">
                <Search size={17} />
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
              <Plus size={16} />
              New conversation
            </button>
            {error && (
              <p className="ac-dialog-error" role="alert">
                {error}
              </p>
            )}
            <div className="ac-history-list" aria-busy={busy}>
              {matches.length ? (
                groups.map((group) => {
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
                            <MessageSquare size={18} />
                            <span>
                              <strong>{c.title}</strong>
                              <small>
                                {agents.find((a) => a.id === c.agent_id)
                                  ?.name || "Agent"}{" "}
                                ·{" "}
                                {new Date(c.updated_at).toLocaleDateString(
                                  undefined,
                                  { month: "short", day: "numeric" },
                                )}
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
                            <Pencil size={15} />
                          </button>
                          <button
                            type="button"
                            className="ac-history-row-action ac-delete-button"
                            aria-label={`Delete ${c.title}`}
                            disabled={busy || disabled}
                            onClick={() => begin(c, "delete")}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      ))}
                    </section>
                  ) : null;
                })
              ) : (
                <div className="ac-history-empty">
                  <MessageSquare size={28} />
                  <strong>
                    {query || filter !== "all"
                      ? "No matching conversations"
                      : "Your conversations will appear here"}
                  </strong>
                  <span>
                    {query || filter !== "all"
                      ? "Try another search or agent."
                      : "Start a chat to save it privately."}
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
                      : "Give this chat a name that is easy to find later."}
                  </Dialog.Description>
                </div>
                <Dialog.Close
                  className="ac-dialog-close"
                  aria-label="Close dialog"
                  disabled={busy}
                >
                  <X size={19} />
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
                    <Loader2 size={16} className="w-spin" />
                  ) : edit?.operation === "delete" ? (
                    <Trash2 size={16} />
                  ) : (
                    <Check size={16} />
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
