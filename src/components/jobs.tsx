"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Play,
  Pause,
  ShieldCheck,
  Zap,
  LoaderCircle,
} from "lucide-react";
import type { Agent } from "@/lib/types";
import type { Job, JobEvent, JobStep } from "@/lib/jobs/schema";
import {
  JobAuthorization,
  explicitEmails,
  type JobCapability,
} from "./job-authorization";
import "./jobs.css";
type Snapshot = {
  jobs: Job[];
  events: JobEvent[];
  steps: (JobStep & { job_id: string })[];
};
const words = (value: string) => value.replaceAll("_", " ");
export function Jobs({ agents, owner }: { agents: Agent[]; owner: boolean }) {
  const [objective, setObjective] = useState("");
  const [employeeId, setEmployee] = useState(
    agents.find((a) => a.status === "active")?.id || "",
  );
  const [mode, setMode] = useState<"review" | "autopilot">("review");
  const [timing, setTiming] = useState("once");
  const [snapshot, setSnapshot] = useState<Snapshot>({
    jobs: [],
    events: [],
    steps: [],
  });
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [capabilities, setCapabilities] = useState<JobCapability[]>([]);
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeTools, setScopeTools] = useState<string[]>([]);
  const [destinations, setDestinations] = useState("");
  const [hour, setHour] = useState(9);
  const [weekday, setWeekday] = useState(1);
  const [limits] = useState({
    steps: 20,
    modelCalls: 80,
    toolCalls: 20,
    externalActions: 10,
    runtimeMs: 900000,
  });
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState<Record<string, unknown>>({});
  const startKey = useRef("");
  const destinationSuggestion = useRef("");
  const request = useCallback(async (body: unknown) => {
    const response = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok)
      throw new Error(data.error || "The request could not be completed.");
    return data;
  }, []);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/jobs", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setSnapshot(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load saved jobs.");
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [refresh]);
  useEffect(() => {
    startKey.current = "";
  }, [
    objective,
    employeeId,
    mode,
    timing,
    scopeTools,
    destinations,
    hour,
    weekday,
    limits,
  ]);
  useEffect(() => {
    if (mode !== "autopilot" || objective.trim().length < 10 || !employeeId)
      return;
    let active = true;
    setScopeLoading(true);
    setCapabilities([]);
    setScopeTools([]);
    const timer = setTimeout(() => {
      void request({ action: "scope", objective, employeeId })
        .then((data) => {
          if (active) {
            setCapabilities(data.capabilities);
            const previousSuggestion = destinationSuggestion.current;
            const nextSuggestion = explicitEmails(objective);
            setDestinations((previous) =>
              !previous.trim() || previous === previousSuggestion
                ? nextSuggestion
                : previous,
            );
            destinationSuggestion.current = nextSuggestion;
            setScopeTools(
              data.capabilities.flatMap((c: JobCapability) =>
                c.tools.map((t) => t.slug),
              ),
            );
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          if (active) setScopeLoading(false);
        });
    }, 800);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, objective, employeeId, request]);
  const run = snapshot.jobs.find((j) => j.id === selected) || snapshot.jobs[0];
  const feed = snapshot.events
    .filter((e) => e.job_id === run?.id)
    .sort((a, b) => a.id - b.id);
  const pending =
    run?.status === "waiting_approval" ? run.state.pending : undefined;
  async function act(body: unknown) {
    setBusy(true);
    setError("");
    try {
      const data = await request(body);
      await refresh();
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    if (!startKey.current) startKey.current = crypto.randomUUID();
    const scopes = capabilities.flatMap((c) => {
      const tools = c.tools
        .filter((t) => scopeTools.includes(t.slug))
        .map((t) => t.slug);
      return tools.length
        ? [
            {
              employeeId,
              toolkit: c.toolkit,
              accountId: c.accountId,
              tools,
              recipients: destinations
                .split(/[,\n]/)
                .map((v) => v.trim())
                .filter(Boolean),
            },
          ]
        : [];
    });
    const data = await act({
      action: "start",
      input: {
        objective,
        employeeId,
        mode,
        confirmation: mode === "autopilot",
        scopes: mode === "autopilot" ? scopes : [],
        timing,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        hour,
        weekday,
        limits,
        key: startKey.current,
      },
    });
    if (data?.job) {
      setSelected(data.job.id);
      startKey.current = "";
    }
  }
  if (!owner)
    return (
      <section className="jobs-panel">
        <h1>AI jobs</h1>
        <p>Ask your workspace owner to start and review jobs.</p>
      </section>
    );
  return (
    <div className="jobs">
      <header className="jobs-heading">
        <span className="jobs-icon">
          <Sparkles />
        </span>
        <div>
          <h1>Give your employee a job</h1>
          <p>Describe the outcome. Your employee figures out the work.</p>
        </div>
      </header>
      {error && (
        <p role="alert" className="jobs-error">
          {error}
        </p>
      )}
      <section
        className="jobs-panel jobs-composer"
        aria-label="Start an AI job"
      >
        <label htmlFor="job-objective">What should get done?</label>
        <textarea
          id="job-objective"
          rows={5}
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="Check emails from infusion201@gmail.com, identify grades, and reply differently depending on whether the grade is above or below 80%."
        />
        <div className="jobs-controls">
          <label>
            AI employee
            <select
              value={employeeId}
              onChange={(e) => setEmployee(e.target.value)}
            >
              {agents
                .filter((a) => a.status === "active")
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          <fieldset className="jobs-modes">
            <legend>How should they work?</legend>
            <button
              type="button"
              className={mode === "review" ? "selected" : ""}
              aria-pressed={mode === "review"}
              onClick={() => setMode("review")}
            >
              <ShieldCheck size={17} /> Review
            </button>
            <button
              type="button"
              className={mode === "autopilot" ? "selected" : ""}
              aria-pressed={mode === "autopilot"}
              onClick={() => setMode("autopilot")}
            >
              <Zap size={17} /> Autopilot (YOLO)
            </button>
          </fieldset>
          <label>
            When
            <select value={timing} onChange={(e) => setTiming(e.target.value)}>
              <option value="once">Once · start now</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="event">When something happens</option>
            </select>
          </label>
        </div>
        <p className="jobs-muted">
          {mode === "review"
            ? "Your employee researches and prepares actions independently. You review every external change before it happens."
            : "Your employee can execute only the routine actions you explicitly authorize below. Other writes and high-risk actions still pause for review."}
        </p>
        {(timing === "daily" || timing === "weekly") && (
          <div className="jobs-controls">
            <label>
              Hour (your timezone)
              <input
                type="number"
                min={0}
                max={23}
                value={hour}
                onChange={(e) => setHour(Number(e.target.value))}
              />
            </label>
            {timing === "weekly" && (
              <label>
                Day
                <select
                  value={weekday}
                  onChange={(e) => setWeekday(Number(e.target.value))}
                >
                  {[
                    "Sunday",
                    "Monday",
                    "Tuesday",
                    "Wednesday",
                    "Thursday",
                    "Friday",
                    "Saturday",
                  ].map((day, i) => (
                    <option key={day} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {timing === "event" && (
          <div className="job-event-automatic">
            <Sparkles size={18} />
            <div>
              <strong>
                {agents.find((a) => a.id === employeeId)?.name ||
                  "Your employee"}{" "}
                will choose how to listen
              </strong>
              <p>
                The right connected app and supported event are selected from
                your request. No trigger setup needed.
              </p>
            </div>
          </div>
        )}
        {mode === "autopilot" && (
          <JobAuthorization
            employee={
              agents.find((a) => a.id === employeeId)?.name || "Your employee"
            }
            capabilities={capabilities}
            loading={scopeLoading}
            selected={scopeTools}
            onSelected={setScopeTools}
            destinations={destinations}
            onDestinations={setDestinations}
          />
        )}
        <div className="jobs-start">
          <button
            className="jobs-primary"
            onClick={() => void start()}
            disabled={
              busy ||
              !employeeId ||
              objective.trim().length < 10 ||
              (mode === "autopilot" &&
                (!scopeTools.length || !destinations.trim() || scopeLoading))
            }
          >
            {busy ? (
              <LoaderCircle className="spin" size={18} />
            ) : (
              <Play size={18} />
            )}
            {mode === "autopilot" ? "Authorize & Start" : "Start"}
          </button>
          <span className="jobs-muted">
            Bounded execution · saved progress · verified results
          </span>
        </div>
      </section>
      <section className="jobs-workspace">
        <aside className="jobs-list">
          <h2>Your jobs</h2>
          {!snapshot.jobs.length && (
            <p className="jobs-muted">
              Your first job starts with an objective.
            </p>
          )}
          {snapshot.jobs.map((job) => (
            <button
              key={job.id}
              className={job.id === run?.id ? "selected" : ""}
              onClick={() => {
                setSelected(job.id);
                setEditing(false);
              }}
            >
              <span>{job.objective}</span>
              <small>
                {words(job.status)} ·{" "}
                {job.mode === "review" ? "Review" : "Autopilot"}
              </small>
            </button>
          ))}
        </aside>
        {run && (
          <section className="jobs-panel jobs-activity">
            <div className="jobs-activity-heading">
              <h2>
                {agents.find((a) => a.id === run.employee_id)?.name ||
                  "Your employee"}
                ’s activity
              </h2>
              <span className="jobs-status">{words(run.status)}</span>
            </div>
            <p>{run.objective}</p>
            {run.next_at && run.status !== "cancelled" && (
              <p className="jobs-muted">
                Next scheduled run: {new Date(run.next_at).toLocaleString()}
              </p>
            )}
            <div className="jobs-actions">
              {["queued", "running", "watching"].includes(run.status) && (
                <button
                  disabled={busy}
                  onClick={() => void act({ action: "pause", id: run.id })}
                >
                  <Pause size={15} />
                  Pause
                </button>
              )}
              {run.status === "paused" && (
                <button
                  disabled={busy}
                  onClick={() => void act({ action: "resume", id: run.id })}
                >
                  Resume
                </button>
              )}
              {run.status === "blocked" && (
                <button
                  disabled={busy}
                  onClick={() => void act({ action: "retry", id: run.id })}
                >
                  Retry
                </button>
              )}
              {(!["completed", "cancelled", "uncertain"].includes(run.status) ||
                (!!run.next_at && run.status !== "cancelled")) && (
                <button
                  disabled={busy}
                  onClick={() => void act({ action: "cancel", id: run.id })}
                >
                  {run.next_at ? "Stop schedule" : "Cancel"}
                </button>
              )}
              {["completed", "cancelled", "blocked"].includes(run.status) && (
                <button
                  disabled={busy}
                  onClick={() => void act({ action: "delete", id: run.id })}
                >
                  Delete job
                </button>
              )}
            </div>
            {run.error && <p className="jobs-error">{run.error}</p>}
            {run.definition?.limits.externalActions === 0 && (
              <p className="jobs-muted">
                Read-only verification: external writes are disabled for this
                job.
              </p>
            )}
            <ol className="jobs-feed">
              {feed.map((e) => (
                <li key={e.id}>
                  <span>{e.message}</span>
                  <time>{new Date(e.created_at).toLocaleTimeString()}</time>
                </li>
              ))}
            </ol>
            {pending && (
              <div className="jobs-review">
                <h3>
                  <ShieldCheck size={18} /> Review proposed change
                </h3>
                <p>
                  {words(pending.toolkit)} · Account {pending.accountId}
                </p>
                <p>
                  <strong>Proposed action:</strong>{" "}
                  {words(
                    pending.tool.split("_").slice(1).join("_"),
                  ).toLowerCase()}
                </p>
                {Object.entries(pending.args)
                  .filter(
                    ([key, value]) =>
                      !["user_id", "include_signature", "is_html"].includes(
                        key,
                      ) && value !== undefined,
                  )
                  .map(([key, value]) => (
                    <label key={key}>
                      {words(key)}
                      {editing && typeof value === "string" ? (
                        <textarea
                          value={String(edited[key] ?? value)}
                          onChange={(e) =>
                            setEdited((v) => ({ ...v, [key]: e.target.value }))
                          }
                        />
                      ) : (
                        <pre>
                          {typeof value === "string"
                            ? value
                            : JSON.stringify(value, null, 2)}
                        </pre>
                      )}
                    </label>
                  ))}
                {pending.sources?.map((source) => (
                  <div className="jobs-source" key={source.resourceId}>
                    <strong>Source · {source.resourceId}</strong>
                    {Object.entries(source.data)
                      .filter(([key]) =>
                        [
                          "sender",
                          "subject",
                          "messageText",
                          "body",
                          "text",
                        ].includes(key),
                      )
                      .map(([key, value]) => (
                        <p key={key}>
                          {typeof value === "string"
                            ? value
                            : JSON.stringify(value)}
                        </p>
                      ))}
                  </div>
                ))}
                <div className="jobs-actions">
                  {editing ? (
                    <>
                      <button
                        className="jobs-primary"
                        disabled={busy}
                        onClick={async () => {
                          const data = await act({
                            action: "edit",
                            id: run.id,
                            expectedHash: (
                              run.state as { pendingHash?: string }
                            ).pendingHash,
                            arguments: edited,
                          });
                          if (data) setEditing(false);
                        }}
                      >
                        Save edits for review
                      </button>
                      <button onClick={() => setEditing(false)}>
                        Discard edits
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="jobs-primary"
                        disabled={busy}
                        onClick={() =>
                          void act({
                            action: "approve",
                            id: run.id,
                            expectedHash: (
                              run.state as { pendingHash?: string }
                            ).pendingHash,
                          })
                        }
                      >
                        Approve
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          setEdited(pending.args);
                          setEditing(true);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act({
                            action: "reject",
                            id: run.id,
                            expectedHash: (
                              run.state as { pendingHash?: string }
                            ).pendingHash,
                          })
                        }
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <details>
              <summary>Advanced execution details</summary>
              <p>Run {run.id}</p>
              <p>
                Gemini requests: {run.model_calls} · Tool calls:{" "}
                {run.tool_calls} · External actions: {run.external_actions}
              </p>
              <pre>
                {JSON.stringify(
                  snapshot.steps.filter((s) => s.job_id === run.id),
                  null,
                  2,
                )}
              </pre>
            </details>
          </section>
        )}
      </section>
    </div>
  );
}
