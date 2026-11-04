"use client";
import { useEffect, useState } from "react";
type Billing = {
  configured: boolean;
  enforced: boolean;
  subscription?: { status: string; period_end: string };
  usage: { kind: string; amount: number }[];
  plans: { name: string; modelRequests: number; toolCalls: number }[];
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [procedures, setProcedures] = useState<Procedure[]>([]);
  const [health, setHealth] = useState("");
  async function load() {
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
    <section className="panel" aria-label="Workspace billing and controls">
      <h2>Billing &amp; usage</h2>
      {error && <p role="alert">{error}</p>}
      {billing && (
        <>
          <p>
            {billing.enforced
              ? `Subscription: ${billing.subscription?.status || "No active subscription"}`
              : "Development mode. Subscription enforcement is off; no usage charges are created."}
          </p>
          <p>
            Monthly requests protect workspace capacity. Failed attempts do not
            count as confirmed operations.
          </p>
          <ul>
            {billing.usage.map((item) => (
              <li key={item.kind}>
                {item.kind.replaceAll("_", " ")}: {item.amount.toLocaleString()}
              </li>
            ))}
          </ul>
          {billing.configured && (
            <div className="jobs-controls">
              <button
                className="button"
                disabled={busy}
                onClick={() => void openBilling("portal")}
              >
                Manage subscription
              </button>
              {billing.plans.map((plan) => (
                <button
                  className="button"
                  disabled={busy}
                  key={plan.name}
                  onClick={() => void openBilling("checkout", plan.name)}
                >
                  Review {plan.name} plan
                </button>
              ))}
            </div>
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
