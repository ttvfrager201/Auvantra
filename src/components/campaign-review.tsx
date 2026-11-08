"use client";
import { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  Mail,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { prepareLeadPreview } from "@/lib/lead-preview";

type Preview = ReturnType<typeof prepareLeadPreview>;
const pageSize = 20;
const issueNames: Record<string, string> = {
  missing_business: "Missing business",
  missing_recipient: "Missing email",
  invalid_recipient: "Invalid email",
  missing_subject: "Missing subject",
  invalid_subject: "Invalid subject",
  missing_body: "Missing message",
  partial_content: "Incomplete message",
  opted_out: "Opted out",
  already_contacted: "Already contacted",
  suppressed: "Suppressed",
  duplicate_recipient: "Duplicate email",
  recipient_suppressed_by_source: "Recipient excluded by another source row",
};
export function CampaignReview({
  preview,
  employeeName,
  budget,
  busy,
  onContinue,
  onConfirm,
  onReject,
  confirmed = false,
}: {
  preview: Preview;
  employeeName: string;
  budget?: { limit: number; used: number };
  busy: boolean;
  onContinue?: () => void;
  onConfirm?: () => void;
  onReject?: () => void;
  confirmed?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [selectedRow, setSelectedRow] = useState<number>();
  const [consent, setConsent] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const records = useMemo(
    () =>
      preview.records.filter((record) => {
        const matches =
          filter === "all" ||
          (filter === "eligible"
            ? record.issues.length === 0
            : record.issues.length > 0);
        return (
          matches &&
          `${record.business} ${record.recipient} ${record.subject}`
            .toLowerCase()
            .includes(query.trim().toLowerCase())
        );
      }),
    [preview.records, query, filter],
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(records.length / pageSize) - 1),
  );
  const visible = records.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const selected = visible.find((r) => r.row === selectedRow) || visible[0];
  const remaining = preview.missingRanges.reduce(
    (total, r) => total + r.end - r.start + 1,
    0,
  );
  const endRow = Math.max(
    1,
    ...preview.ranges.map((r) => Number(r.match(/\d+$/)?.[0] || 0)),
    ...preview.missingRanges.map((r) => r.end),
  );
  const scanned = endRow - remaining;
  const reset = () => {
    setPage(0);
    setSelectedRow(undefined);
    setCopyStatus("");
  };
  const canRaise = budget && budget.limit < 10 && onContinue;
  async function copy() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(
        `To: ${selected.recipient}\nSubject: ${selected.subject}\n\n${selected.body}`,
      );
      setCopyStatus("Message copied");
    } catch {
      setCopyStatus(
        "Copy unavailable. You can select and copy the message text.",
      );
    }
  }
  return (
    <section className="campaign-review" aria-label="Lead campaign preview">
      <header className="campaign-heading">
        <div className="campaign-heading-icon">
          <Mail size={21} />
        </div>
        <div>
          <span className="campaign-eyebrow">EMAIL OUTREACH</span>
          <h3>Campaign review</h3>
          <p>Review the exact messages prepared from your sheet.</p>
        </div>
        <span className={`campaign-state ${preview.complete ? "ready" : ""}`}>
          {confirmed ? (
            <>
              <Check size={13} /> Preview confirmed
            </>
          ) : preview.complete ? (
            "Ready to review"
          ) : (
            "Partial preview"
          )}
        </span>
      </header>
      <div className="campaign-stats" aria-label="Campaign counts">
        <div>
          <span>Prepared</span>
          <strong>{preview.counts.populated.toLocaleString()}</strong>
          <small>verified lead rows</small>
        </div>
        <div>
          <span>Eligible for review</span>
          <strong>{preview.counts.valid.toLocaleString()}</strong>
          <small>complete, unique emails</small>
        </div>
        <div>
          <span>Excluded</span>
          <strong>{preview.counts.excluded.toLocaleString()}</strong>
          <small>need attention or suppression</small>
        </div>
      </div>
      <div className="campaign-source">
        <FileSpreadsheet size={15} />
        <span title={preview.sheetName}>{preview.sheetName}</span>
        <span className="campaign-source-label">Verified source</span>
      </div>
      <div className="campaign-progress">
        <div>
          <span>
            {preview.complete
              ? "Worksheet scan complete"
              : "Partial preview · more rows remain"}
          </span>
          <strong>
            {scanned.toLocaleString()} / {endRow.toLocaleString()} worksheet
            rows
          </strong>
        </div>
        <progress
          aria-label="Worksheet rows scanned"
          value={scanned}
          max={endRow}
        />
        {!preview.complete && (
          <p>
            These counts cover only the rows already read. Unread rows are still
            unknown.
          </p>
        )}
      </div>
      {budget && (
        <div className="campaign-budget" role="status">
          <strong>Continue preparing the remaining rows</strong>
          <p>
            {employeeName} has used {budget.used} of {budget.limit} allowed tool
            calls for this task. The verified rows below are saved.
          </p>
          {canRaise ? (
            <>
              <label className="campaign-consent">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  disabled={busy}
                />
                <span>
                  I allow {employeeName} up to 10 tool calls per task.
                </span>
              </label>
              <button
                className="jobs-primary"
                disabled={!consent || busy}
                onClick={onContinue}
              >
                Save limit &amp; continue reading <ArrowRight size={14} />
              </button>
              <small>
                This updates the employee’s call limit. It does not approve
                sending emails.
              </small>
            </>
          ) : (
            <a href="/dashboard/agents">
              Open employee settings <ArrowRight size={13} />
            </a>
          )}
        </div>
      )}
      <div className="campaign-toolbar">
        <label className="campaign-search">
          <Search size={16} />
          <input
            type="search"
            placeholder="Search business or email"
            aria-label="Search recipients"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              reset();
            }}
          />
        </label>
        <div
          className="campaign-filters"
          role="group"
          aria-label="Filter recipients"
        >
          {[
            ["all", "All"],
            ["eligible", "Eligible"],
            ["excluded", "Excluded"],
          ].map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                reset();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="campaign-workspace">
        <div className="campaign-recipients">
          <div className="campaign-list-heading">
            <span>RECIPIENTS</span>
            <span>
              {records.length.toLocaleString()}{" "}
              {query || filter !== "all" ? "matching" : "loaded"}
            </span>
          </div>
          <div
            className="campaign-recipient-list"
            role="group"
            aria-label="Recipients"
          >
            {visible.map((record) => (
              <button
                className={selected?.row === record.row ? "active" : ""}
                aria-pressed={selected?.row === record.row}
                key={record.row}
                onClick={() => {
                  setSelectedRow(record.row);
                  setCopyStatus("");
                }}
              >
                <span className="campaign-avatar" aria-hidden="true">
                  {record.business.trim().slice(0, 1) || "?"}
                </span>
                <span className="campaign-recipient-text">
                  <strong>{record.business || "Unnamed business"}</strong>
                  <span>{record.recipient || "Missing recipient"}</span>
                  <small>
                    Row {record.row} <i>·</i>{" "}
                    <em className={record.issues.length ? "excluded" : ""}>
                      {record.issues.length
                        ? "Excluded"
                        : "Eligible for review"}
                    </em>
                  </small>
                </span>
              </button>
            ))}
            {!visible.length && (
              <div className="campaign-empty">
                <Search size={25} />
                <strong>
                  {preview.records.length
                    ? "No matching recipients"
                    : "No populated lead rows in this read"}
                </strong>
                <p>
                  {preview.records.length
                    ? "Try a different search or filter."
                    : "Read the remaining source ranges before concluding the worksheet is empty."}
                </p>
              </div>
            )}
          </div>
          <nav className="campaign-pagination" aria-label="Recipient pages">
            <span>
              {records.length
                ? `${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, records.length)} of ${records.length.toLocaleString()}`
                : "0 results"}
            </span>
            <div>
              <button
                aria-label="Previous recipient page"
                disabled={currentPage === 0}
                onClick={() => {
                  setPage(currentPage - 1);
                  setSelectedRow(undefined);
                  setCopyStatus("");
                }}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                aria-label="Next recipient page"
                disabled={(currentPage + 1) * pageSize >= records.length}
                onClick={() => {
                  setPage(currentPage + 1);
                  setSelectedRow(undefined);
                  setCopyStatus("");
                }}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          </nav>
        </div>
        <article
          className="campaign-message"
          aria-label="Prepared email preview"
        >
          {selected ? (
            <>
              <div className="campaign-message-heading">
                <span>
                  <Mail size={14} /> PREPARED MESSAGE · ROW {selected.row}
                </span>
                <button
                  onClick={() => void copy()}
                  aria-label="Copy prepared message"
                >
                  <Copy size={14} /> Copy
                </button>
              </div>
              <p className="campaign-copy-status" role="status">
                {copyStatus}
              </p>
              {selected.issues.length > 0 && (
                <div className="campaign-exclusion">
                  <strong>Excluded from delivery</strong>
                  <ul>
                    {selected.issues.map((issue) => (
                      <li key={issue}>
                        {issueNames[issue] || issue.replaceAll("_", " ")}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <dl className="campaign-envelope">
                <div>
                  <dt>To</dt>
                  <dd>{selected.recipient || "Missing recipient"}</dd>
                </div>
                <div>
                  <dt>Business</dt>
                  <dd>{selected.business || "Not provided"}</dd>
                </div>
              </dl>
              <h4>{selected.subject || "No subject provided"}</h4>
              <pre
                className="campaign-message-body"
                tabIndex={0}
                aria-label="Prepared email body"
              >
                {selected.body || "No email body provided"}
              </pre>
              <footer>
                <ShieldCheck size={14} />
                <span>Exact source text. Previewing does not send email.</span>
              </footer>
            </>
          ) : (
            <div className="campaign-empty">
              <Mail size={30} />
              <strong>No message selected</strong>
              <p>Choose a recipient to inspect their exact subject and body.</p>
            </div>
          )}
        </article>
      </div>
      <details className="campaign-readiness">
        <summary>
          <ShieldCheck size={16} />
          <strong>Delivery requirements</strong>
          <span>Separate sending approval required</span>
        </summary>
        <p>
          Your messages are prepared. Open delivery setup to verify your sender and
          unsubscribe list, then review and authorize the exact sending batch.
        </p>
        <ul>
          <li>
            Confirming this preview does not send messages. Delivery setup shows
            the actual readiness checks and a separate Approve and send action.
          </li>
        </ul>
      </details>
      <footer className="campaign-review-footer">
        <div>
          <ShieldCheck size={18} />
          <span>
            <strong>
              {confirmed
                ? "Preview confirmed"
                : preview.complete
                  ? "Ready for your review"
                  : "Finish reading before confirming"}
            </strong>
            <small>
              {preview.complete
                ? "Confirmation covers this exact preview. Delivery is still not authorized."
                : "Partial lists cannot be approved as a complete campaign."}
            </small>
          </span>
        </div>
        {onConfirm && (
          <div className="campaign-confirm-actions">
            {onReject && (
              <button disabled={busy} onClick={onReject}>
                Reject preview
              </button>
            )}
            <button
              className="jobs-primary"
              disabled={busy || !preview.complete}
              onClick={onConfirm}
            >
              Confirm preview only <Check size={15} />
            </button>
          </div>
        )}
      </footer>
    </section>
  );
}
