"use client";
import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Mail,
  ListTodo,
  Database,
  Activity,
  AlertCircle,
} from "lucide-react";
import {
  normalizedResultSchema,
  cleanNormalizedResult,
  isTechnicalResultField,
  safeExternalUrl,
  type ResultItem,
} from "@/lib/tool-result";
import { chatReceiptSchema, type ChatReceipt } from "@/lib/chat-apps";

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
    <div className="result-card">
      <span className="result-icon">
        <Icon size={17} />
      </span>
      <div className="result-card-content">
        <div className="result-card-title">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {item.title}
              <ExternalLink size={12} />
            </a>
          ) : (
            item.title
          )}
          {item.status && <span className="result-badge">{item.status}</span>}
        </div>
        {item.description && <p>{item.description}</p>}
        <dl>
          {fields.map((f, i) => (
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>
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
  return (
    <article className="result-card email-card">
      <span className="result-icon">
        <Mail size={17} />
      </span>
      <div className="result-card-content">
        <div className="result-card-title">
          {item.title}
          {email.unread === true && (
            <span className="result-badge">Unread</span>
          )}
        </div>
        <div className="email-sender">
          {email.senderName}
          {email.senderEmail && (
            <span>
              {email.senderName ? ` <${email.senderEmail}>` : email.senderEmail}
            </span>
          )}
        </div>
        {email.receivedAt && (
          <time dateTime={email.receivedAt} suppressHydrationWarning>
            {new Date(email.receivedAt).toLocaleString()}
          </time>
        )}
        <p className={expanded ? "email-body" : "email-preview"}>
          {expanded
            ? email.body || "Full message content was not returned."
            : email.preview || "No preview available."}
        </p>
        <div className="email-actions">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Collapse" : "Read email"}
          </button>
          {item.url && (
            <a
              href={safeExternalUrl(item.url)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in Gmail <ExternalLink size={12} />
            </a>
          )}
          {onReply && email.messageId && email.senderEmail && (
            <button type="button" onClick={() => setDrafting(!drafting)}>
              Reply
            </button>
          )}
        </div>
        {drafting && (
          <form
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
              Reply to {email.senderEmail}
              <textarea
                required
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={6000}
              />
            </label>
            <button type="submit">Review reply</button>
            <small>
              Gmail permissions are checked before sending. Confirm the exact
              reply in the approval card.
            </small>
          </form>
        )}
      </div>
    </article>
  );
}
export const TaskCard = RecordCard;
export function MetricCard({ item }: { item: ResultItem }) {
  return (
    <div className="result-metrics">
      {item.fields.map((f, i) => (
        <div key={i}>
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
              {columns.map((c) => (
                <td key={c}>
                  {item.fields.find((f) => f.label === c)?.value ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function ActionResult({ receipt }: { receipt: ChatReceipt }) {
  return (
    <div
      className={`result-action ${receipt.successful ? "success" : "failure"}`}
      role="status"
    >
      {receipt.successful ? (
        <CheckCircle2 size={15} />
      ) : (
        <AlertCircle size={15} />
      )}
      <span>
        {receipt.successful ? "Completed" : "Not completed"}
        {receipt.error ? ` · ${receipt.error}` : ""}
      </span>
    </div>
  );
}
export function UniversalToolResult({
  receipt: original,
  onReply,
}: {
  receipt: ChatReceipt;
  onReply?: (text: string) => void;
}) {
  const [replacement, setReplacement] = useState<ChatReceipt | null>(null);
  const [approving, setApproving] = useState(false);
  const [error, setError] = useState("");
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
    }
  }
  const [expanded, setExpanded] = useState(false);
  const parsed = normalizedResultSchema.safeParse(receipt.result);
  const result = parsed.success
    ? { ...parsed, data: cleanNormalizedResult(parsed.data) }
    : parsed;
  // Also clean receipts saved before transport metadata was filtered server-side.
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
  const visible = expanded ? items : items.slice(0, 5);
  const tabular =
    visible.length > 1 &&
    visible.every((i) => i.kind === "record" && i.title === "Result" && !i.url);
  return (
    <section
      className="universal-result"
      aria-label={`${receipt.toolkit} results`}
    >
      <ActionResult receipt={receipt} />
      {receipt.approval && (
        <div className="result-approval">
          <strong>Review action · {receipt.toolkit}</strong>
          <p>{receipt.name}</p>
          <dl>
            {Object.entries(JSON.parse(receipt.approval.arguments)).map(
              ([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd>
                    {typeof value === "object"
                      ? "Additional parameters included"
                      : String(value)}
                  </dd>
                </div>
              ),
            )}
          </dl>
          <details>
            <summary>Review all action parameters</summary>
            <pre>{receipt.approval.arguments}</pre>
          </details>
          <button
            type="button"
            disabled={approving}
            onClick={() => void approve()}
          >
            {approving ? "Executing approved action…" : "Approve once"}
          </button>
          <button
            type="button"
            disabled={approving}
            onClick={() => void approve("allow")}
          >
            Approve & always allow this integration
          </button>
          <small>
            Always allow applies to this account and AI employee. Change it in
            Integrations. Approval expires after 10 minutes.
          </small>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {tabular ? (
        <DataTable items={visible} />
      ) : (
        <div className="result-list">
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
      {items.length > 5 && (
        <button
          type="button"
          className="result-show-more"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : `Show all ${items.length} results`}
        </button>
      )}
      <details>
        <summary>Technical details</summary>
        <dl>
          <div>
            <dt>App</dt>
            <dd>{receipt.toolkit}</dd>
          </div>
          <div>
            <dt>Checked at</dt>
            <dd>{receipt.at}</dd>
          </div>
        </dl>
      </details>
      {result.success && result.data.notice && (
        <p className="result-notice">{result.data.notice}</p>
      )}
    </section>
  );
}
