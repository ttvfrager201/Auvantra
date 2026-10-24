"use client";
import { useState } from "react";
export function OnboardingForm({ business }: { business: string }) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <main className="auth-form-wrap" style={{ minHeight: "100dvh" }}>
      <div className="auth-form">
        <h2>Set up your workspace.</h2>
        <p className="muted">
          Your account is signed in. Finish creating your business workspace.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const business = new FormData(e.currentTarget).get("business");
            setBusy(true);
            setError("");
            try {
              const r = await fetch("/api/auth/workspace", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ business }),
              });
              const data = await r.json();
              if (!r.ok) throw new Error(data.error);
              window.location.href = "/dashboard";
            } catch (e) {
              setError(e instanceof Error ? e.message : "Please try again.");
              setBusy(false);
            }
          }}
        >
          <label>
            Business name
            <input
              name="business"
              defaultValue={business}
              minLength={2}
              maxLength={100}
              required
            />
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button className="button primary full" disabled={busy}>
            {busy ? "Setting up…" : "Create workspace"}
          </button>
        </form>
        <button
          className="text-button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await fetch("/api/auth/logout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              });
              if (!r.ok) throw new Error("Could not sign out.");
              window.location.href = "/login";
            } catch (e) {
              setError(e instanceof Error ? e.message : "Please try again.");
              setBusy(false);
            }
          }}
        >
          Sign out
        </button>
      </div>
    </main>
  );
}
