"use client";
import { useEffect, useState } from "react";
import { Activity, RefreshCw, AlertCircle } from "lucide-react";
import type { GeminiScheduler } from "@/lib/gemini/scheduler";
type Usage = Awaited<ReturnType<GeminiScheduler["snapshot"]>> & {
  projects: {
    id: string;
    label: string;
    identity: string;
    keys: { id: string; label: string }[];
  }[];
  notice: string;
};
export function AIUsage() {
  const [usage, setUsage] = useState<Usage | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  async function refresh(signal?: AbortSignal) {
    setLoading(true);
    try {
      const response = await fetch("/api/ai-usage", {
        signal,
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Could not load AI usage.");
      setUsage(data);
      setError("");
    } catch (error) {
      if (!signal?.aborted)
        setError(
          error instanceof Error ? error.message : "Could not load usage.",
        );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => void refresh(controller.signal), 15000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  return (
    <section className="ai-usage" aria-label="AI Usage">
      <header>
        <div>
          <h1>
            <Activity size={22} />
            AI Usage
          </h1>
          <p>Gemini capacity and automatic failover across this deployment.</p>
        </div>
        <button
          type="button"
          className="button"
          disabled={loading}
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} className={loading ? "w-spin" : ""} />
          Refresh
        </button>
      </header>
      {error && (
        <p className="ai-usage-error" role="alert">
          <AlertCircle size={16} />
          {error}
        </p>
      )}
      {!usage && loading && <p role="status">Loading Gemini usage…</p>}
      {usage && (
        <>
          <div className="ai-usage-stats">
            <div>
              <span>Active model</span>
              <strong>{usage.active?.model || "No requests yet"}</strong>
            </div>
            <div>
              <span>Queued requests</span>
              <strong>{usage.queued}</strong>
            </div>
            <div>
              <span>Daily reset</span>
              <strong>
                {new Date(usage.resetAt).toLocaleString(undefined, {
                  timeZone: "America/Los_Angeles",
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  timeZoneName: "short",
                })}
              </strong>
            </div>
            <div>
              <span>Shared storage</span>
              <strong>{usage.backend}</strong>
            </div>
          </div>
          {usage.projects.map((project) => (
            <section key={project.id} className="ai-usage-project">
              <h2>{project.label}</h2>
              <p>
                {project.identity === "verified"
                  ? "Project verified by Google"
                  : project.identity === "configured"
                    ? "Project number configured by administrator"
                    : "Project identity unknown: all keys share one conservative pool"}{" "}
                · {project.keys.map((key) => key.label).join(" / ")}
              </p>
              <div className="ai-usage-table">
                <table>
                  <thead>
                    <tr>
                      <th>Model</th>
                      <th>Availability</th>
                      <th>Used today</th>
                      <th>Remaining</th>
                      <th>RPM</th>
                      <th>TPM</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.models
                      .filter((model) => model.project === project.id)
                      .map((model) => (
                        <tr key={model.model}>
                          <th>{model.model}</th>
                          <td>
                            <span
                              className={
                                model.available
                                  ? "ai-available"
                                  : "ai-unavailable"
                              }
                            >
                              {model.available
                                ? "Available"
                                : model.reason?.replaceAll("_", " ") ||
                                  "At capacity"}
                            </span>
                          </td>
                          <td>
                            {model.requestsToday} / {model.limits.rpd}
                          </td>
                          <td>{model.remainingToday}</td>
                          <td>
                            {model.rpm} / {model.targetRpm}
                            <small>Provider: {model.limits.rpm}</small>
                          </td>
                          <td>
                            {model.tpm.toLocaleString()} /{" "}
                            {model.targetTpm.toLocaleString()}
                            <small>
                              Provider: {model.limits.tpm.toLocaleString()}
                            </small>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
          <section className="ai-usage-events">
            <h2>Recent rate limits and fallback events</h2>
            {usage.events.length ? (
              <ul>
                {usage.events.map((event, i) => (
                  <li key={`${event.at}-${i}`}>
                    <time>{new Date(event.at).toLocaleTimeString()}</time>
                    <strong>{event.model}</strong>
                    <span>
                      {event.type.replaceAll("_", " ")} ·{" "}
                      {event.reason.replaceAll("_", " ")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No rate-limit errors or fallback events recorded.</p>
            )}
          </section>
          <p className="ai-usage-note">{usage.notice}</p>
        </>
      )}
    </section>
  );
}
