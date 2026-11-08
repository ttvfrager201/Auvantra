"use client";
import { useState, type FormEvent } from "react";
import type { Business } from "@/lib/types";

export function BusinessSettings({ business }: { business: Business }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/knowledge", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.get("name"),
          services: form.get("services"),
          hours: form.get("hours"),
          pricing: form.get("pricing"),
          duration: Number(form.get("duration")),
          timezone: form.get("timezone"),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Settings could not be saved.");
      setMessage("Business profile saved.");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Settings could not be saved.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel business-settings">
      <div className="panel-heading">
        <div>
          <h2>Business profile</h2>
          <p>Alex uses these details when helping customers and your team.</p>
        </div>
      </div>
      <form className="business-settings-form" onSubmit={save}>
        <label>
          Business name
          <input
            name="name"
            required
            minLength={2}
            maxLength={100}
            defaultValue={business.name}
          />
        </label>
        <label>
          Services
          <textarea
            name="services"
            required
            minLength={5}
            maxLength={3000}
            rows={3}
            defaultValue={business.services}
            placeholder="What does your business offer?"
          />
        </label>
        <label>
          Business hours
          <textarea
            name="hours"
            required
            minLength={3}
            maxLength={300}
            rows={2}
            defaultValue={business.hours}
            placeholder="When are you open, and in what time zone?"
          />
        </label>
        <label>
          Pricing and policies
          <textarea
            name="pricing"
            required
            minLength={3}
            maxLength={2000}
            rows={3}
            defaultValue={business.pricing}
            placeholder="Share pricing guidance and key policies."
          />
        </label>
        <div className="business-settings-row">
          <label>
            Appointment length (minutes)
            <input
              name="duration"
              type="number"
              required
              min={15}
              max={480}
              step={15}
              defaultValue={business.duration}
            />
          </label>
          <label>
            Time zone
            <input
              name="timezone"
              required
              maxLength={80}
              defaultValue={business.timezone}
              placeholder="America/New_York"
            />
          </label>
        </div>
        <div className="business-settings-actions">
          <div>
            {error && <p role="alert">{error}</p>}
            {message && <p role="status">{message}</p>}
          </div>
          <button className="button primary" disabled={busy}>
            {busy ? "Saving…" : "Save business profile"}
          </button>
        </div>
      </form>
    </section>
  );
}
