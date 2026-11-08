"use client";
import { useEffect, useState } from "react";
import type { Campaign, Recipient } from "@/lib/campaigns/model";
type Snapshot = {
  campaign: Campaign;
  recipients: Recipient[];
  counts: Record<string, number> | null;
  total: number;
  accounts: { accountId: string; name: string }[];
  providerNotice: string;
};
export function CampaignDelivery({ id }: { id: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(0),
    [consent, setConsent] = useState(false);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, page, search: query, ...extra }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setSnapshot(data);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load delivery state.",
      );
    } finally {
      setBusy(false);
    }
  }
  const c = snapshot?.campaign;
  useEffect(() => {
    setConsent(false);
  }, [c?.manifest_hash]);
  useEffect(() => {
    if (!c || !["running", "checking"].includes(c.status)) return;
    const timer = setInterval(() => void act("load"), 10000);
    return () => clearInterval(timer);
  });
  const locked =
      !!c && ["running", "completed", "cancelled"].includes(c.status),
    counts = snapshot?.counts || {};
  return (
    <section className="campaign-readiness" aria-label="Campaign delivery">
      <h3>Send your prepared campaign</h3>
      <p>
        Preview confirmation only confirms the prepared text. Sending needs
        sender setup and a separate approval of the exact delivery batch.
      </p>
      {!c && (
        <button disabled={busy} onClick={() => void act("load")}>
          Set up delivery
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {c && (
        <>
          <p role="status">
            {c.status.replaceAll("_", " ")}
            {c.error ? `: ${c.error}` : ""}
          </p>
          <p>{snapshot.providerNotice}</p>
          <ul>
            {Object.entries(c.checks).map(([key, value]) => (
              <li key={key}>
                <strong>
                  {key.replaceAll("_", " ")}:{" "}
                  {value.status.replaceAll("_", " ")}
                </strong>{" "}
                — {value.message}
              </li>
            ))}
          </ul>
          <details open={!c.setup}>
            <summary>Sender and recipient setup</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const d = new FormData(e.currentTarget),
                  emails = (key: string) =>
                    String(d.get(key) || "")
                      .split(/[\s,;]+/)
                      .filter(Boolean);
                void act("setup", {
                  setup: {
                    accountId: d.get("accountId"),
                    toolkit: "gmail",
                    senderEmail: d.get("senderEmail"),
                    businessName: d.get("businessName"),
                    postalAddress: d.get("postalAddress"),
                    permissionConfirmed: d.get("permission") === "on",
                    unsubscribeListConfirmed: d.get("lists") === "on",
                    contactedListConfirmed: d.get("contacts") === "on",
                    suppressionEmails: emails("suppression"),
                    contactedEmails: emails("contacted"),
                    dailyCap: Number(d.get("dailyCap")),
                    spacingSeconds: 120,
                  },
                });
              }}
            >
              <fieldset disabled={locked || busy}>
                <p>
                  <label>
                    Sending account{" "}
                    <select
                      required
                      name="accountId"
                      defaultValue={c.setup?.accountId}
                    >
                      <option value="">Choose connected Gmail</option>
                      {snapshot.accounts.map((a) => (
                        <option value={a.accountId} key={a.accountId}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>{" "}
                  <a href="/dashboard/integrations">Connect account</a>
                </p>
                <p>
                  <label>
                    Gmail address{" "}
                    <input
                      required
                      type="email"
                      name="senderEmail"
                      defaultValue={c.setup?.senderEmail}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Business name{" "}
                    <input
                      required
                      name="businessName"
                      defaultValue={c.setup?.businessName}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Business postal address{" "}
                    <textarea
                      required
                      minLength={10}
                      name="postalAddress"
                      defaultValue={c.setup?.postalAddress}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Addresses that must not receive email{" "}
                    <textarea
                      name="suppression"
                      placeholder="Paste your current unsubscribe and do-not-contact list"
                      defaultValue={c.setup?.suppressionEmails.join("\n")}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    <input
                      required
                      type="checkbox"
                      name="lists"
                      defaultChecked={c.setup?.unsubscribeListConfirmed}
                    />{" "}
                    This is my complete current unsubscribe and do-not-contact
                    list. If empty, I confirm there are no entries.
                  </label>
                </p>
                <p>
                  <label>
                    People previously contacted{" "}
                    <textarea
                      name="contacted"
                      defaultValue={c.setup?.contactedEmails.join("\n")}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    <input
                      required
                      type="checkbox"
                      name="contacts"
                      defaultChecked={c.setup?.contactedListConfirmed}
                    />{" "}
                    I have included my previous outreach contacts. Gmail history
                    and saved deliveries will also be checked.
                  </label>
                </p>
                <p>
                  <label>
                    <input
                      required
                      type="checkbox"
                      name="permission"
                      defaultChecked={c.setup?.permissionConfirmed}
                    />{" "}
                    I am authorized to send from this account, contact these
                    recipients, and send these truthful messages under the
                    requirements that apply to my business and audience.
                  </label>
                </p>
                <p>
                  We add a working unsubscribe link, your business name and
                  postal address to every final message. Opt-outs apply across
                  this workspace.
                </p>
                <p>
                  <label>
                    Maximum recipients per rolling day{" "}
                    <input
                      required
                      type="number"
                      min={1}
                      max={100}
                      name="dailyCap"
                      defaultValue={c.setup?.dailyCap || 50}
                    />
                  </label>
                </p>
                <button>Save and check readiness</button>
              </fieldset>
            </form>
          </details>
          {c.setup && !locked && (
            <button disabled={busy} onClick={() => void act("check")}>
              Check readiness again
            </button>
          )}
          <p>
            Sender: {c.transport?.sender || "Not verified"}.{" "}
            {Object.entries(counts)
              .map(([k, v]) => `${v} ${k}`)
              .join(" · ")}
          </p>
          {c.setup && (
            <p>
              Schedule: at least 2 minutes apart, at most {c.setup.dailyCap}{" "}
              recipients per rolling day. At least{" "}
              {Math.ceil(
                ((counts.pending || 0) + (counts.sent || 0)) / c.setup.dailyCap,
              )}{" "}
              days for eligible messages; provider limits and other sending may
              extend this.
            </p>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(0);
              void act("load", { page: 0 });
            }}
          >
            <label>
              Search complete delivery batch{" "}
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button disabled={busy}>Search</button>
          </form>
          <div style={{ maxHeight: 450, overflow: "auto" }}>
            {snapshot.recipients.map((r) => (
              <details key={r.row}>
                <summary>
                  {r.recipient} — {r.status}
                  {r.reason ? `: ${r.reason}` : ""}
                </summary>
                <h4>{r.subject}</h4>
                <pre style={{ whiteSpace: "pre-wrap" }}>{r.body}</pre>
                {r.status === "pending" &&
                  ["ready", "paused", "requires_attention"].includes(
                    c.status,
                  ) && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const d = new FormData(e.currentTarget);
                        void act("edit", {
                          row: r.row,
                          expectedHash: c.manifest_hash,
                          subject: d.get("subject"),
                          body: d.get("body"),
                        });
                      }}
                    >
                      <label>
                        Subject{" "}
                        <input
                          required
                          name="subject"
                          defaultValue={r.subject}
                        />
                      </label>
                      <label>
                        Message{" "}
                        <textarea required name="body" defaultValue={r.body} />
                      </label>
                      <p>
                        Keep the business and unsubscribe footer. Saving removes
                        prior send approval.
                      </p>
                      <button disabled={busy}>Save changes</button>
                    </form>
                  )}
              </details>
            ))}
          </div>
          <p>
            Page {page + 1} of {Math.max(1, Math.ceil(snapshot.total / 20))} ·{" "}
            {snapshot.total} matching recipients
          </p>
          <button
            disabled={busy || page === 0}
            onClick={() => {
              setPage(page - 1);
              void act("load", { page: page - 1 });
            }}
          >
            Previous
          </button>
          <button
            disabled={busy || (page + 1) * 20 >= snapshot.total}
            onClick={() => {
              setPage(page + 1);
              void act("load", { page: page + 1 });
            }}
          >
            Next
          </button>
          <p>
            <label>
              <input
                type="checkbox"
                checked={consent}
                disabled={c.status !== "ready"}
                onChange={(e) => setConsent(e.target.checked)}
              />{" "}
              I authorize this exact complete recipient-by-recipient batch,
              sending account, message text, business footer and schedule.
              Excluded recipients will not be sent.
            </label>
          </p>
          <button
            disabled={busy || c.status !== "ready" || !consent}
            onClick={() =>
              void act("approve", { expectedHash: c.manifest_hash })
            }
          >
            Approve and send
          </button>
          {c.status === "running" && (
            <button disabled={busy} onClick={() => void act("pause")}>
              Pause sending
            </button>
          )}
          {c.status === "paused" && (
            <button disabled={busy} onClick={() => void act("resume")}>
              Resume
            </button>
          )}
          {!["cancelled", "completed"].includes(c.status) && (
            <button disabled={busy} onClick={() => void act("cancel")}>
              Cancel remaining messages
            </button>
          )}
          <button disabled={busy} onClick={() => void act("load")}>
            Refresh status
          </button>
        </>
      )}
    </section>
  );
}
