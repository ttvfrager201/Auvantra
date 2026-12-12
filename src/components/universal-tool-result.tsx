"use client";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Database,
  FileText,
  ListTodo,
  Mail,
  Plug,
  ShieldAlert,
} from "lucide-react";
import {
  normalizedResultSchema,
  cleanNormalizedResult,
  fieldLabel,
  isTechnicalResultField,
  safeExternalUrl,
  type ResultItem,
} from "@/lib/tool-result";
import { chatReceiptSchema, type ChatReceipt } from "@/lib/chat-apps";

function formatToolkitName(slug: string): string {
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

function formatActionName(name: string, tool: string, toolkit: string): string {
  const raw = (name || tool || "").trim();
  if (!raw) return "Action";
  if (/\s/.test(raw) && /[a-z]/.test(raw)) return raw;
  const prefix = toolkit.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  let stripped = raw.toUpperCase();
  if (prefix && stripped.startsWith(`${prefix}_`)) {
    stripped = stripped.slice(prefix.length + 1);
  }
  const words = stripped
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);
  if (!words.length) return raw;
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return words.join(" ");
}

function formatReceiptTime(at: string): string {
  try {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return at;
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return at;
  }
}

function formatMessageTime(at: string): string {
  try {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return at;
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return at;
  }
}

function formatHumanKey(key: string): string {
  const label = fieldLabel(key).trim();
  if (!label) return key;
  return label[0].toUpperCase() + label.slice(1);
}

function statusTone(
  value: string,
): "positive" | "warning" | "danger" | "neutral" {
  const v = value.trim().toLowerCase();
  if (["paid", "completed", "approved", "done", "active", "connected", "sent"].includes(v))
    return "positive";
  if (["overdue", "failed", "rejected", "declined", "void", "cancelled", "expired"].includes(v))
    return "danger";
  if (["open", "pending", "partially paid", "awaiting approval", "in progress", "draft", "unread"].includes(v))
    return "warning";
  return "neutral";
}

function parseApprovalArgs(raw: string): [string, string][] {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return [];
    return Object.entries(parsed)
      .filter(([, value]) => value !== undefined && value !== null && value !== "")
      .map(([key, value]) => [
        formatHumanKey(key),
        typeof value === "object"
          ? "Structured details included"
          : String(value),
      ]);
  } catch {
    return [];
  }
}

function RecordCard({ item }: { item: ResultItem }) {
  const Icon = {
    resource: FileText,
    message: Mail,
    task: ListTodo,
    record: Database,
    metric: Activity,
  }[item.kind];
  const href = safeExternalUrl(item.url);
  const labelKey = (label: string) =>
    label.toLowerCase().replace(/[^a-z0-9]/g, "");
  const fields = item.fields
    .filter((field) => {
      const key = labelKey(field.label);
      if (
        [
          "id",
          "createdtime",
          "createdat",
          "displayurl",
          "linklabel",
          "webviewlink",
          "htmlurl",
          "weburl",
          "url",
          "link",
          "parents",
          "name",
          "title",
        ].includes(key)
      )
        return false;
      return (
        item.kind !== "resource" ||
        [
          "mimetype",
          "type",
          "modifiedtime",
          "updatedat",
          "language",
          "visibility",
          "owner",
        ].includes(key)
      );
    })
    .slice(0, 4)
    .map((field) => {
      const key = labelKey(field.label);
      if (key === "mimetype") {
        const types: Record<string, string> = {
          "application/pdf": "PDF document",
          "application/vnd.google-apps.document": "Google Docs",
          "application/vnd.google-apps.spreadsheet": "Google Sheets",
          "application/vnd.google-apps.presentation": "Google Slides",
          "application/vnd.google-apps.folder": "Folder",
        };
        return { label: "Type", value: types[field.value] || field.value };
      }
      if (["modifiedtime", "updatedat"].includes(key)) {
        const date = new Date(field.value);
        return Number.isNaN(date.getTime())
          ? null
          : {
              label: "Updated",
              value: new Intl.DateTimeFormat("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
                timeZone: "UTC",
              }).format(date),
            };
      }
      return field;
    })
    .filter((field) => field !== null);

  return (
    <div className="result-card exec-record-row">
      <div className="exec-record-top">
        <span className="exec-record-lead">
          <Icon size={15} className="exec-record-icon" aria-hidden="true" />
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="exec-record-link"
            >
              <span>{item.title}</span>
              <ArrowUpRight size={13} />
            </a>
          ) : (
            <span className="exec-record-title">{item.title}</span>
          )}
        </span>
        {item.status && (
          <span className={`exec-status-flag is-${statusTone(item.status)}`}>
            <i aria-hidden="true" />
            {item.status}
          </span>
        )}
      </div>
      {item.description && (
        <p className="exec-record-desc">{item.description}</p>
      )}
      {fields.length > 0 && (
        <dl className="exec-meta-strip">
          {fields.map((f, i) => (
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
export const ResourceCard = RecordCard;

export function MessageCard({
  item,
  onReply,
}: {
  item: ResultItem;
  onReply?: (text: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState("");
  const email = item.email;
  if (!email) return <RecordCard item={item} />;
  const senderLabel = email.senderName || email.senderEmail || "Sender";
  const senderInitial = senderLabel.trim().slice(0, 1).toUpperCase() || "M";
  const mailHref = item.url ? safeExternalUrl(item.url) : undefined;

  return (
    <article
      className={`result-card email-card exec-email-row ${
        expanded || drafting ? "is-expanded" : ""
      }`}
    >
      <div className="exec-email-meta">
        <div className="exec-email-sender">
          <span className="exec-sender-badge" aria-hidden="true">
            {senderInitial}
          </span>
          <strong>{email.senderName || email.senderEmail}</strong>
          {email.senderName && email.senderEmail && (
            <span className="exec-email-address">{email.senderEmail}</span>
          )}
        </div>
        <div className="exec-email-right">
          {email.unread === true && (
            <span className="exec-status-flag is-warning">
              <i aria-hidden="true" />
              Unread
            </span>
          )}
          {email.receivedAt && (
            <time dateTime={email.receivedAt} suppressHydrationWarning>
              {formatMessageTime(email.receivedAt)}
            </time>
          )}
        </div>
      </div>

      <h4 className="exec-email-subject">{item.title}</h4>

      <p className={expanded ? "exec-email-body" : "exec-email-preview"}>
        {expanded
          ? email.body || "Full message content was not returned."
          : email.preview || "No preview available."}
      </p>

      <div className="email-actions exec-email-actions">
        <button
          type="button"
          className="exec-ghost-pill"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Hide full message" : "Read email"}
        </button>
        {onReply && email.messageId && email.senderEmail && (
          <button
            type="button"
            className="exec-ghost-pill is-accent"
            onClick={() => setDrafting(!drafting)}
          >
            {drafting ? "Cancel reply" : "Reply"}
          </button>
        )}
        {mailHref && (
          <a
            className="exec-inline-link"
            href={mailHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>Open in Gmail</span>
            <ArrowUpRight size={12} />
          </a>
        )}
      </div>

      {drafting && (
        <form
          className="email-reply-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) {
              onReply?.(
                `Prepare a reply using the connected Gmail tools to message ${email.messageId}${email.threadId ? ` in thread ${email.threadId}` : ""}, addressed to ${email.senderEmail}. Reply body: ${draft.trim()}\nVerify tool capability and permissions. Require the approval card before sending; do not claim it was sent before execution.`,
              );
              setDrafting(false);
            }
          }}
        >
          <label>
            <span>Reply to {email.senderEmail}</span>
            <textarea
              required
              placeholder="Write your reply draft…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={6000}
            />
          </label>
          <div className="email-reply-footer">
            <small>
              Requires your confirmation in an approval card before sending.
            </small>
            <button type="submit" className="exec-approve-primary">
              Review reply
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
export const TaskCard = RecordCard;

export function MetricCard({ item }: { item: ResultItem }) {
  return (
    <div className="result-metrics exec-metric-strip">
      {item.fields.map((f, i) => (
        <div key={i} className="exec-metric-cell">
          <span>{f.label}</span>
          <strong>{f.value}</strong>
        </div>
      ))}
    </div>
  );
}

export function DataTable({ items }: { items: ResultItem[] }) {
  const columns = [
    ...new Set(items.flatMap((i) => i.fields.map((f) => f.label))),
  ].slice(0, 8);
  return (
    <div
      className="result-table-scroll"
      tabIndex={0}
      role="region"
      aria-label="Tool result records"
    >
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={i}>
              {columns.map((c) => {
                const value = item.fields.find((f) => f.label === c)?.value ?? "—";
                const tone =
                  c.toLowerCase().includes("status") || c.toLowerCase().includes("state")
                    ? statusTone(value)
                    : "neutral";
                return (
                  <td key={c}>
                    {tone !== "neutral" && value !== "—" ? (
                      <span className={`exec-status-flag is-${tone}`}>
                        <i aria-hidden="true" />
                        {value}
                      </span>
                    ) : (
                      value
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ActionResult({ receipt }: { receipt: ChatReceipt }) {
  const pendingApproval = !!receipt.approval;
  const pending = pendingApproval || receipt.executionState === "queued";
  const stateLabel =
    receipt.executionState &&
    {
      queued: "Approved · awaiting receipt",
      unconfirmed: "Outcome unconfirmed",
      expired: "Approval expired",
    }[receipt.executionState];
  return (
    <div
      className={`result-action ${
        pending ? "pending" : receipt.successful ? "success" : "failure"
      }`}
      role="status"
    >
      {pending ? (
        <Clock3 size={13} />
      ) : receipt.successful ? (
        <CheckCircle2 size={13} />
      ) : (
        <AlertCircle size={13} />
      )}
      <span>
        {stateLabel ||
          (pendingApproval
            ? "Awaiting approval"
            : receipt.successful
              ? "Completed"
              : "Not completed")}
        {!pendingApproval && receipt.error ? ` · ${receipt.error}` : ""}
      </span>
    </div>
  );
}

export function UniversalToolResult({
  receipt: original,
  onReply,
  onExecutionMessage,
}: {
  receipt: ChatReceipt;
  onReply?: (text: string) => void;
  onExecutionMessage?: (text: string) => void;
}) {
  const [replacement, setReplacement] = useState<ChatReceipt | null>(null);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [showTech, setShowTech] = useState(false);
  const [revision, setRevision] = useState(0);
  const messageHandler = useRef(onExecutionMessage);
  useEffect(() => {
    messageHandler.current = onExecutionMessage;
  }, [onExecutionMessage]);
  const token = original.approval?.token;
  useEffect(() => {
    if (!token?.startsWith("rt:")) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let delay = 1000;
    async function refresh() {
      try {
        const response = await fetch("/api/chat/tool-approval", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, mode: "status" }),
          signal: controller.signal,
        });
        if (!response.ok) {
          if (response.status < 500 && response.status !== 429) return;
        } else {
          const data = await response.json();
          if (controller.signal.aborted) return;
          if (data.receipt)
            setReplacement(chatReceiptSchema.parse(data.receipt));
          if (typeof data.message === "string")
            messageHandler.current?.(data.message);
          if (!data.poll) return;
        }
      } catch {
        // A lost status response is safe to retry. This path never approves a write.
      }
      if (!controller.signal.aborted) {
        timer = setTimeout(refresh, delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, revision]);

  const receipt = replacement || original;
  async function approve(mode: "once" | "allow" = "once") {
    if (!receipt.approval || approving) return;
    setApproving(true);
    setError("");
    try {
      const response = await fetch("/api/chat/tool-approval", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: receipt.approval.token, mode }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Approval failed.");
      setReplacement(chatReceiptSchema.parse(data.receipt));
      if (data.notice) setError(data.notice);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Approval failed.");
    } finally {
      setApproving(false);
      setRevision((value) => value + 1);
    }
  }

  const parsed = normalizedResultSchema.safeParse(receipt.result);
  const result = parsed.success
    ? { ...parsed, data: cleanNormalizedResult(parsed.data) }
    : parsed;
  const items = (result.success && receipt.successful ? result.data.items : [])
    .map((item) => ({
      ...item,
      fields: item.fields.filter(
        (field) =>
          !isTechnicalResultField(field.label) &&
          !/^\s*[\[{]/.test(field.value),
      ),
    }))
    .filter(
      (item) =>
        item.fields.length > 0 ||
        item.description ||
        item.url ||
        item.kind !== "record",
    );
  const visible = expanded ? items : items.slice(0, 6);
  const tabular =
    visible.length > 1 &&
    visible.every((i) => i.kind === "record" && i.title === "Result" && !i.url);
  const toolkitName = formatToolkitName(receipt.toolkit);
  const actionTitle = formatActionName(receipt.name, receipt.tool, receipt.toolkit);
  const approvalArgs = receipt.approval
    ? parseApprovalArgs(receipt.approval.arguments)
    : [];
  const hasLogo = !!receipt.logo && receipt.logo.startsWith("https://");
  const notice = result.success ? result.data.notice : "";
  const hasFooter = !!notice || items.length > 6;

  return (
    <section
      className={`universal-result exec-receipt ${
        receipt.approval
          ? "is-approval"
          : receipt.successful
            ? "is-success"
            : "is-failure"
      }`}
      aria-label={`${receipt.toolkit} results`}
    >
      <header className="exec-receipt-head">
        <span className="exec-inline-app" aria-hidden="true">
          {hasLogo ? (
            <img
              src={receipt.logo}
              alt=""
              loading="lazy"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          ) : (
            <Plug size={14} />
          )}
        </span>
        <div className="exec-receipt-title">
          <strong>{actionTitle}</strong>
          <span>{toolkitName}</span>
        </div>
        <div className="exec-receipt-right">
          <ActionResult receipt={receipt} />
          <time
            className="exec-receipt-time"
            dateTime={receipt.at}
            suppressHydrationWarning
          >
            {formatReceiptTime(receipt.at)}
          </time>
          <button
            type="button"
            className="exec-details-btn"
            aria-expanded={showTech}
            onClick={() => setShowTech((v) => !v)}
          >
            <span>Details</span>
            <ChevronRight
              size={12}
              className={showTech ? "is-open" : ""}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {receipt.approval && (
        <div className="result-approval">
          <div className="exec-approval-head">
            <ShieldAlert size={16} />
            <div>
              <strong>Review before running in {toolkitName}</strong>
              <p>Alex prepared this action and paused for your confirmation.</p>
            </div>
          </div>
          {approvalArgs.length > 0 && (
            <dl className="exec-approval-params">
              {approvalArgs.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <details className="exec-raw-params">
            <summary>
              <ChevronRight size={13} className="exec-disclosure-arrow" />
              <span>Review all action parameters</span>
            </summary>
            <pre>{receipt.approval.arguments}</pre>
          </details>
          <div className="exec-approval-actions">
            <button
              type="button"
              className="exec-approve-primary"
              disabled={approving}
              onClick={() => void approve()}
            >
              {approving ? "Executing approved action…" : "Approve once"}
            </button>
            <button
              type="button"
              className="exec-approve-secondary"
              disabled={approving}
              onClick={() => void approve("allow")}
            >
              Approve &amp; always allow this integration
            </button>
          </div>
          <small>
            Always allow applies to this account and AI employee. Approval
            expires after 10 minutes.
          </small>
        </div>
      )}

      {receipt.executionState === "unconfirmed" && (
        <p role="status">
          Check the connected app before trying again. Alex has no execution
          receipt.
        </p>
      )}
      {error && (
        <p className="exec-receipt-alert" role="alert">
          {error}
        </p>
      )}

      {(tabular || visible.length > 0) && (
        <div className="exec-receipt-body">
          {tabular ? (
            <DataTable items={visible} />
          ) : (
            <div
              className={`result-list ${visible.length > 1 ? "is-multi" : ""}`}
            >
              {visible.map((item, i) =>
                item.kind === "metric" ? (
                  <MetricCard key={i} item={item} />
                ) : item.email ? (
                  <MessageCard key={i} item={item} onReply={onReply} />
                ) : (
                  <RecordCard key={i} item={item} />
                ),
              )}
            </div>
          )}
        </div>
      )}

      {hasFooter && (
        <footer className="exec-receipt-foot">
          {notice ? <p className="exec-foot-notice">{notice}</p> : <span />}
          {items.length > 6 && (
            <button
              type="button"
              className="exec-ghost-pill"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show fewer" : `Show all ${items.length} results`}
            </button>
          )}
        </footer>
      )}

      {showTech && (
        <div className="exec-tech-drawer">
          <dl>
            <div>
              <dt>App</dt>
              <dd>{receipt.toolkit}</dd>
            </div>
            <div>
              <dt>Action</dt>
              <dd>{receipt.tool}</dd>
            </div>
            <div>
              <dt>Checked at</dt>
              <dd>{receipt.at}</dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
