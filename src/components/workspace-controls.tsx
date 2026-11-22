"use client";
import { useEffect, useState } from "react";
type Billing = {
  configured: boolean;
  currentPlan: string | null;
  pendingPlan?: string | null;
  currentLimits: {
    chatMessages: number;
    workflowRuns: number;
    workCredits: number;
  } | null;
  enforced: boolean;
  subscription?: {
    status: string;
    price_id?: string;
    period_end: string;
    trial_end?: string;
    cancel_at_period_end?: boolean;
    canceled_at?: string | null;
  };
  usage: { kind: string; amount: number; reserved: number }[];
  periodStart: string;
  periodEnd: string;
  plans: {
    name: string;
    price?: string;
    priceCents: number;
    chatMessages: number;
    workflowRuns: number;
    workCredits: number;
    employees: number;
    applications: number;
    scheduledWorkflows: number;
    concurrentJobs: number;
    triggers: number;
    members: number;
    historyDays: number;
  }[];
  invoices: {
    id: string;
    status: string;
    currency: string;
    amount_paid: number;
    hosted_invoice_url: string | null;
    invoice_pdf: string | null;
    created_at: string;
  }[];
};
type Procedure = {
  user_id: string;
  account_id: string;
  tool: string;
  version: string;
  schema_fingerprint: string;
  successes: number;
  status: string;
};
export function WorkspaceControls() {
  const [billing, setBilling] = useState<Billing>();
  const managesExisting =
    !!billing?.subscription?.price_id &&
    !["canceled", "incomplete_expired", "inactive", "free"].includes(
      billing.subscription?.status || "",
    );
  const subscription = billing?.subscription;
  const cancellationScheduled =
    subscription?.cancel_at_period_end && subscription.status === "active";
  const canceled = subscription?.status === "canceled";
  const free = billing?.currentPlan === "free";
  const periodEnd = billing?.periodEnd
    ? new Date(billing.periodEnd).toLocaleDateString()
    : null;
  const statusLabel = free
    ? "Free plan"
    : canceled
      ? "Subscription canceled"
      : cancellationScheduled
        ? "Cancellation scheduled"
        : subscription?.status === "active"
          ? "Active subscription"
          : subscription?.status === "past_due"
            ? "Payment overdue"
            : "Free plan";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [procedures, setProcedures] = useState<Procedure[]>([]);
  const [health, setHealth] = useState("");
  async function load() {
    setError("");
    try {
      const response = await fetch("/api/billing", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setBilling(result);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Billing could not be checked.",
      );
    }
  }
  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  async function openBilling(action: "checkout" | "portal", plan?: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, plan, key: crypto.randomUUID() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const url = new URL(result.url);
      if (
        url.protocol !== "https:" ||
        !["checkout.stripe.com", "billing.stripe.com"].includes(url.hostname)
      )
        throw new Error("Billing destination could not be verified.");
      window.location.assign(url.href);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Billing could not be opened.");
    } finally {
      setBusy(false);
    }
  }
  async function inspect() {
    setError("");
    for (const [url, update] of [
      [
        "/api/procedures",
        (data: { procedures: Procedure[] }) => setProcedures(data.procedures),
      ],
      [
        "/api/worker-health",
        (data: { worker: { available: boolean } }) =>
          setHealth(
            data.worker.available
              ? "The background worker is available."
              : "The background worker is unavailable. Queued work is saved.",
          ),
      ],
    ] as const) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        update(data);
      } catch (e) {
        setError(
          e instanceof Error
            ? e.message
            : "Advanced settings could not be loaded.",
        );
      }
    }
  }
  async function revoke(procedure: Procedure, status: "disabled" | "revoked") {
    setBusy(true);
    try {
      const response = await fetch("/api/procedures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: procedure.user_id,
          accountId: procedure.account_id,
          tool: procedure.tool,
          version: procedure.version,
          fingerprint: procedure.schema_fingerprint,
          status,
        }),
      });
      if (!response.ok) throw new Error("The procedure could not be changed.");
      await inspect();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel billing-panel" aria-label="Billing and usage">
      <div className="billing-heading">
        <div>
          <h2>Billing &amp; usage</h2>
          <p>Your AI team, with a plan that fits the work.</p>
        </div>
        {billing?.subscription?.price_id && (
          <button
            className="button"
            disabled={busy}
            onClick={() => void openBilling("portal")}
          >
            Manage billing
          </button>
        )}
      </div>
      {error && (
        <div className="ao-error" role="alert">
          {error}{" "}
          <button className="button" type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {!billing && !error && (
        <div className="ao-billing-loading" role="status">
          <span className="sr-only">Loading your plan and usage...</span>
          <div />
          <div />
          <div />
        </div>
      )}
      {billing && (
        <>
          <div
            className="billing-summary"
            data-active={free || billing.subscription?.status === "active"}
          >
            <span className="billing-status" role="status">
              {statusLabel}
            </span>
            <h3>
              {billing.currentPlan
                ? billing.currentPlan[0].toUpperCase() +
                  billing.currentPlan.slice(1)
                : "Choose your plan"}
            </h3>
            <p>
              {canceled
                ? "Your paid subscription has ended. You can keep working within the Free allowance, or upgrade below."
                : free
                  ? `Your free allowance resets ${periodEnd || "on the first of each month"}. No card required.`
                  : cancellationScheduled
                    ? `Your plan stays active${periodEnd ? ` until ${periodEnd}` : " until the end of your paid period"}. It will not renew. Manage billing to keep your subscription.`
                    : billing.pendingPlan
                      ? `Paid access until ${periodEnd || "the end of your billing period"}. Review your selected plan in Manage billing.`
                      : subscription?.status === "active"
                        ? `Next renewal ${periodEnd || "—"}`
                        : subscription?.status === "past_due"
                          ? "Update your payment method in Manage billing."
                          : "Start free, or choose a monthly plan for more capacity."}
            </p>
          </div>
          {billing.pendingPlan && (
            <p role="status">
              Your selected {billing.pendingPlan} plan has not been paid for
              yet. Your current paid plan and allowances remain{" "}
              {billing.currentPlan}. Review the subscription and charges in
              Manage billing.
            </p>
          )}
          {billing.subscription?.status === "past_due" && (
            <p role="alert">
              Your payment failed. Update your payment method in Manage
              subscription.
            </p>
          )}
          {billing.subscription?.status === "canceled" && (
            <p role="status">
              Your saved work is retained. Free limits now apply. Upgrade for
              more employees, connections, and workflow capacity.
            </p>
          )}
          {billing.currentLimits && (
            <div
              className="billing-current-usage"
              aria-label="Current cycle usage"
            >
              {(
                [
                  [
                    "Alex messages",
                    "chat_messages",
                    billing.currentLimits.chatMessages,
                  ],
                  [
                    "Workflow runs",
                    "workflow_runs",
                    billing.currentLimits.workflowRuns,
                  ],
                  [
                    "Work credits",
                    "work_credits",
                    billing.currentLimits.workCredits,
                  ],
                ] as const
              ).map(([label, meter, limit]) => {
                const item = billing.usage.find((u) => u.kind === meter);
                const used = Number(item?.amount || 0);
                const reserved = Number(item?.reserved || 0);
                const ratio = (used + reserved) / limit;
                return (
                  <div className="billing-meter" key={meter}>
                    <div>
                      <span>{label}</span>
                      <strong>
                        {used.toLocaleString()} / {limit.toLocaleString()}
                      </strong>
                    </div>
                    <progress
                      value={Math.min(used + reserved, limit)}
                      max={limit}
                    />
                    <small>
                      {Math.max(0, limit - used - reserved).toLocaleString()}{" "}
                      remaining
                      {reserved > 0
                        ? ` · ${reserved.toLocaleString()} reserved`
                        : ""}
                    </small>
                    {ratio >= 0.8 && (
                      <p role="status">
                        {ratio >= 1
                          ? "Allowance exhausted. Upgrade to continue."
                          : ratio >= 0.95
                            ? "95% used. Your allowance is nearly exhausted."
                            : "80% used. Review your plan before your next large task."}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <p>
            Work credits are your monthly budget for AI processing and actions
            in connected apps. Longer conversations and tasks with more steps
            use more credits. Message and workflow limits apply separately.{" "}
            <a href="/billing-policy">See how credits are calculated</a>.
          </p>
          <div className="billing-plans">
            {billing.plans.map((plan) => {
              const current =
                billing.currentPlan === plan.name &&
                (free || billing.subscription?.status === "active");
              const specs = [
                ["Alex messages", plan.chatMessages, "chat_messages"],
                ["Workflow runs", plan.workflowRuns, "workflow_runs"],
                ["Work credits", plan.workCredits, "work_credits"],
              ] as const;
              return (
                <article
                  className="billing-plan"
                  key={plan.name}
                  data-popular={plan.name === "pro"}
                  data-current={current}
                >
                  <header>
                    <h3>{plan.name[0].toUpperCase() + plan.name.slice(1)}</h3>
                    {plan.name === "pro" && (
                      <span className="billing-popular">Most popular</span>
                    )}
                  </header>
                  <div className="billing-price">
                    <strong>${plan.priceCents / 100}</strong>
                    <span>/month</span>
                  </div>
                  {specs.map(([label, limit, meter]) => (
                    <p key={meter}>
                      {limit.toLocaleString()} {label.toLowerCase()} / month
                    </p>
                  ))}
                  <p>{plan.employees} active AI employees</p>
                  <p>
                    {plan.name === "business" ? "Unlimited" : plan.applications}{" "}
                    connected applications
                    {plan.name === "business" &&
                      " (provider limits and abuse safeguards apply)"}
                  </p>
                  {plan.name === "free" && (
                    <>
                      <p>Alex + 1 specialist · 1 member</p>
                      <p>1 active workflow · Daily scheduling</p>
                      <p>7-day activity history · No card required</p>
                    </>
                  )}
                  <p>
                    {plan.name === "free"
                      ? "Manual approvals included"
                      : "Multi-app workflows · Manual approvals"}
                  </p>
                  <button
                    className="button"
                    disabled={
                      busy ||
                      current ||
                      !billing.configured ||
                      (plan.name === "free" ? !managesExisting : !plan.price)
                    }
                    onClick={() =>
                      void openBilling(
                        managesExisting || plan.name === "free"
                          ? "portal"
                          : "checkout",
                        plan.name,
                      )
                    }
                  >
                    {current
                      ? "Current plan"
                      : plan.name === "free"
                        ? "Manage cancellation"
                        : billing.subscription?.status === "active"
                          ? `Change to ${plan.name}`
                          : `Subscribe to ${plan.name}`}
                  </button>
                </article>
              );
            })}
          </div>
          <h3>Billing history</h3>
          {billing.invoices.length ? (
            <ul>
              {billing.invoices.map((invoice) => (
                <li key={invoice.id}>
                  {new Date(invoice.created_at).toLocaleDateString()} ·{" "}
                  {(invoice.amount_paid / 100).toLocaleString(undefined, {
                    style: "currency",
                    currency: invoice.currency.toUpperCase(),
                  })}{" "}
                  · {invoice.status}{" "}
                  {invoice.hosted_invoice_url && (
                    <a
                      href={invoice.hosted_invoice_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      View receipt
                    </a>
                  )}{" "}
                  {invoice.invoice_pdf && (
                    <a
                      href={invoice.invoice_pdf}
                      target="_blank"
                      rel="noreferrer"
                    >
                      PDF
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No invoices yet.</p>
          )}
        </>
      )}
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) void inspect();
        }}
      >
        <summary>Advanced · verified procedures and worker health</summary>
        <p>{health}</p>
        <p>
          Procedures contain validated field shapes, with no saved customer
          values. Revocation prevents reuse.
        </p>
        {procedures.length === 0 ? (
          <p>No learned procedures are available.</p>
        ) : (
          <ul>
            {procedures.map((p) => (
              <li
                key={[
                  p.user_id,
                  p.account_id,
                  p.tool,
                  p.version,
                  p.schema_fingerprint,
                ].join(":")}
              >
                {p.tool} · {p.version} · {p.successes} confirmations ·{" "}
                {p.status}
                {p.status === "active" && (
                  <button
                    disabled={busy}
                    onClick={() => void revoke(p, "disabled")}
                  >
                    Disable
                  </button>
                )}
                {p.status !== "revoked" && (
                  <button
                    disabled={busy}
                    onClick={() => void revoke(p, "revoked")}
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
