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
export const MessageCard = RecordCard;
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
}: {
  receipt: ChatReceipt;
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
        (field) => !isTechnicalResultField(field.label),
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
    visible.length > 1 && visible.every((i) => i.kind === "record");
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
          <pre>{receipt.approval.arguments}</pre>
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
      {result.success && result.data.notice && (
        <p className="result-notice">{result.data.notice}</p>
      )}
    </section>
  );
}
