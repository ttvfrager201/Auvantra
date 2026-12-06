"use client";
import { UsageVisibility, useWorkspaceUsage } from "./workspace-usage";
import { firstTask } from "@/lib/first-task";
import { usageBlocksTask } from "@/lib/usage-visibility";
import { jobTitle } from "@/lib/job-title";
import { jobApprovalRule } from "@/lib/jobs/approval-rules";
import { JobScopeApproval } from "./job-scope-approval";
import { MailPolicyNotice } from "./mail-policy-notice";
import { suggestTiming, recurringTimingIntent } from "@/lib/jobs/timing";
import { CampaignReview } from "./campaign-review";
import { campaignFromObservations } from "@/lib/sheet-evidence";
import { leadCampaignObjective } from "@/lib/lead-preview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { CompletedJobNotification } from "@/lib/job-notifications";
type Snapshot = {
  worker?: { available: boolean };
  jobs: Job[];
  events: JobEvent[];
  steps: (JobStep & { job_id: string })[];
  agents?: Agent[];
};
const words = (value: string) => value.replaceAll("_", " ");
const statusLabels: Record<string, string> = {
  blocked: "Needs attention",
  partially_completed: "Partially completed",
  waiting_reconnection: "Reconnect to continue",
  unsupported: "Unsupported",
  waiting_approval: "Ready for review",
  running: "Preparing",
  queued: "Queued",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
  uncertain: "Needs verification",
  watching: "Waiting for an event",
};
const statusFor = (job: Job) =>
  ["blocked", "completed", "uncertain"].includes(job.status)
    ? job.state?.outcome || job.status
    : job.status;
export function Jobs({
  agents,
  owner,
  notifications,
}: {
  agents: Agent[];
  owner: boolean;
  notifications?: {
    unread: CompletedJobNotification[];
    markRead: (jobs: CompletedJobNotification[]) => void;
    markAllRead: () => void;
  };
}) {
  const usage = useWorkspaceUsage();
  const [workFilter, setWorkFilter] = useState("all");
  const [inboxPage, setInboxPage] = useState(0);
  const [workQuery, setWorkQuery] = useState("");
  const [workSort, setWorkSort] = useState("recent");
  const [objective, setObjective] = useState("");
  const [employeeId, setEmployee] = useState(
    agents.find((a) => a.status === "active")?.id || "",
  );
  const [mode, setMode] = useState<"review" | "autopilot">("review");
  const [timing, setTiming] = useState("once");
  const [timingConfirmed, setTimingConfirmed] = useState(false);
  const suggestedTiming = suggestTiming(objective);
  const [snapshot, setSnapshot] = useState<Snapshot>({
    jobs: [],
    events: [],
    steps: [],
  });
  const [selected, setSelected] = useState("");
  const [composeOpen, setComposeOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [capabilities, setCapabilities] = useState<JobCapability[]>([]);
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeTools, setScopeTools] = useState<string[]>([]);
  const [destinations, setDestinations] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [weekday, setWeekday] = useState(1);
  const [limits] = useState({
    steps: 20,
    modelCalls: 80,
    toolCalls: 20,
    externalActions: 10,
    runtimeMs: 900000,
  });
  const [editing, setEditing] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [edited, setEdited] = useState<Record<string, unknown>>({});
  useEffect(() => {
    const jobId = new URLSearchParams(window.location.search).get("job");
    if (jobId) setSelected(jobId);
    const params = new URLSearchParams(window.location.search);
    if (params.get("new") === "1") setComposeOpen(true);
    const status = params.get("status");
    if (status && ["active", "review", "completed"].includes(status))
      setWorkFilter(status);
    let draft: string | null = null;
    try {
      draft = sessionStorage.getItem("auvantra:first-job-draft");
    } catch {}
    const slug = new URLSearchParams(window.location.search).get("firstTask");
    draft ||=
      slug && /^[a-z0-9_-]{1,100}$/i.test(slug)
        ? firstTask({ slug, name: slug })
        : null;
    if (draft) {
      setObjective(draft);
      setMode("review");
      setTiming("once");
      setComposeOpen(true);
      try {
        sessionStorage.removeItem("auvantra:first-job-draft");
      } catch {}
    }
  }, []);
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
    minute,
    weekday,
    limits,
  ]);
  useEffect(() => {
    setError("");
  }, [objective, employeeId, mode]);
  useEffect(() => {
    if (mode !== "autopilot" || objective.trim().length < 10 || !employeeId)
      return;
    let active = true;
    setError("");
    setScopeLoading(true);
    setCapabilities([]);
    setScopeTools([]);
    const timer = setTimeout(() => {
      void request({ action: "scope", objective, employeeId })
        .then((data) => {
          if (active) {
            setError("");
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
  const visibleJobs = snapshot.jobs
    .filter(
      (job) =>
        job.objective.toLowerCase().includes(workQuery.toLowerCase()) &&
        (workFilter === "all" ||
          (workFilter === "active"
            ? ![
                "completed",
                "failed",
                "cancelled",
                "waiting_approval",
              ].includes(job.status)
            : workFilter === "review"
              ? ["waiting_approval", "blocked", "uncertain"].includes(
                  job.status,
                )
              : workFilter === "scheduled"
                ? !!job.schedule
                : job.status === workFilter)),
    )
    .sort((a, b) =>
      workSort === "oldest"
        ? a.created_at.localeCompare(b.created_at)
        : b.updated_at.localeCompare(a.updated_at),
    );
  useEffect(() => setInboxPage(0), [workQuery, workFilter, workSort]);
  const run = snapshot.jobs.find((j) => j.id === selected);
  const campaignPreview = useMemo(
    () =>
      run && leadCampaignObjective(run.objective)
        ? campaignFromObservations(
            snapshot.steps.filter((s) => s.job_id === run.id),
          )
        : undefined,
    [run?.id, run?.objective, snapshot.steps],
  );
  const feed = snapshot.events
    .filter((e) => e.job_id === run?.id)
    .sort((a, b) => a.id - b.id);
  const pending =
    run?.status === "waiting_approval" ? run.state.pending : undefined;
  const campaignConfirmation =
    pending?.tool === "AGENTOS_REVIEW_CAMPAIGN_PREVIEW";
  useEffect(() => {
    setEditing(false);
    setEdited({});
    setInspectOpen(false);
  }, [run?.id, run?.state.pendingHash]);
  const reviewConfirmed =
    !!campaignPreview?.complete &&
    run?.state.pending?.tool === "AGENTOS_REVIEW_CAMPAIGN_PREVIEW" &&
    !!run.state.pendingHash &&
    run.state.approvedHash === run.state.pendingHash;
  const activeEmployee = (snapshot.agents || agents).find(
    (a) => a.id === run?.employee_id,
  );
  const budgetBlocked =
    !!campaignPreview &&
    run?.status === "blocked" &&
    /tool.?calls?|tool budget/i.test(run.error || "") &&
    !!activeEmployee &&
    run.tool_calls >= activeEmployee.toolLimit;
  async function continueCampaignReading() {
    if (
      !run ||
      !activeEmployee ||
      !budgetBlocked ||
      activeEmployee.toolLimit >= 10
    )
      return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/agents/${encodeURIComponent(run.employee_id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ toolLimit: 10 }),
        },
      );
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not save the employee limit.");
      await request({ action: "retry", id: run.id });
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not continue preparation.",
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  }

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
    if (usageBlocksTask(usage.data, "job")) {
      setError(
        "Your plan has no allowance for a new job. Review the allowance below.",
      );
      return;
    }
    if (
      (suggestedTiming || recurringTimingIntent(objective)) &&
      !timingConfirmed
    ) {
      setError("Confirm the suggested timing below, or choose Run once.");
      return;
    }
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
        minutes,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        hour,
        minute,
        weekday,
        limits,
        key: startKey.current,
      },
    });
    void usage.refresh();
    if (data?.job) {
      setSelected(data.job.id);
      setComposeOpen(false);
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
          <h1>Track and review work</h1>
          <p>
            Follow each assignment from the original request through its result.
          </p>
        </div>
        {
          <button
            className="jobs-new-button"
            aria-expanded={composeOpen}
            onClick={() => setComposeOpen((open) => !open)}
          >
            {composeOpen ? "Close composer" : "New job"}
          </button>
        }
      </header>
      {snapshot.worker?.available === false &&
        snapshot.jobs.some(
          (j) =>
            ["queued", "running", "watching"].includes(j.status) ||
            (!!j.next_at && j.status !== "cancelled"),
        ) && (
          <p role="status" className="jobs-error">
            Background execution is unavailable. Ask your workspace
            administrator to restore it; your jobs are saved.
          </p>
        )}
      {error && (
        <p role="alert" className="jobs-error">
          {error}
        </p>
      )}
      {composeOpen && (
        <section
          className="jobs-panel jobs-composer"
          aria-label="Start an AI job"
        >
          <div className="jobs-compose-heading">
            <h2>Give your employee a goal</h2>
            <button className="button" onClick={() => setComposeOpen(false)}>
              Cancel
            </button>
          </div>
          <label htmlFor="job-objective">What should get done?</label>
          <textarea
            id="job-objective"
            rows={5}
            value={objective}
            onChange={(e) => {
              setObjective(e.target.value);
              setTimingConfirmed(false);
            }}
            placeholder="Every morning, check customer inquiries and prepare replies for review."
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
                <Zap size={17} /> Autopilot
              </button>
            </fieldset>
            <label>
              When
              <select
                value={timing}
                onChange={(e) => {
                  setTiming(e.target.value);
                  setTimingConfirmed(true);
                }}
              >
                <option value="once">Once · start now</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="interval">At a regular interval</option>
                <option value="event">When something happens</option>
              </select>
            </label>
          </div>
          {!suggestedTiming &&
            recurringTimingIntent(objective) &&
            !timingConfirmed && (
              <p role="status">
                Should this run daily, weekly, or once? Choose when above.
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setTiming("once");
                    setTimingConfirmed(true);
                    setError("");
                  }}
                >
                  Run once
                </button>
              </p>
            )}
          {suggestedTiming && !timingConfirmed && (
            <div className="jobs-panel" role="status">
              <p>{suggestedTiming.description}. Is that the timing you want?</p>
              <button
                type="button"
                className="button primary"
                onClick={() => {
                  setTiming(suggestedTiming.timing);
                  if (suggestedTiming.minutes !== undefined)
                    setMinutes(suggestedTiming.minutes);
                  if (suggestedTiming.hour !== undefined)
                    setHour(suggestedTiming.hour);
                  if (suggestedTiming.minute !== undefined)
                    setMinute(suggestedTiming.minute);
                  if (suggestedTiming.weekday !== undefined)
                    setWeekday(suggestedTiming.weekday);
                  setTimingConfirmed(true);
                  setError("");
                }}
              >
                Confirm timing
              </button>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setTiming("once");
                  setTimingConfirmed(true);
                  setError("");
                }}
              >
                Run once
              </button>
            </div>
          )}
          <p className="jobs-muted">
            {mode === "review"
              ? "Your employee researches and prepares actions independently. You review every external change before it happens."
              : "Your employee can execute only the routine actions you explicitly authorize below. Other writes and high-risk actions still pause for review."}
          </p>
          {timing === "interval" && (
            <label>
              Run every (minutes)
              <input
                type="number"
                min={5}
                max={525600}
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
              />
            </label>
          )}
          {(timing === "daily" || timing === "weekly") && (
            <div className="jobs-controls">
              <label>
                Time (your timezone)
                <input
                  type="time"
                  value={`${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`}
                  onChange={(e) => {
                    const [h, m] = e.target.value.split(":").map(Number);
                    setHour(h);
                    setMinute(m);
                  }}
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
          <UsageVisibility state={usage} kind="job" />
          <div className="jobs-start">
            <button
              className="jobs-primary"
              onClick={() => void start()}
              disabled={
                busy ||
                usageBlocksTask(usage.data, "job") ||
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
      )}
      <div
        className="au-work-filters"
        aria-label="Find work"
        hidden={!!run || composeOpen}
      >
        <input
          aria-label="Search jobs"
          placeholder="Find a task or outcome..."
          value={workQuery}
          onChange={(e) => setWorkQuery(e.target.value)}
        />
        <select
          aria-label="Filter jobs by status"
          value={workFilter}
          onChange={(e) => setWorkFilter(e.target.value)}
        >
          <option value="all">All work</option>
          <option value="active">In progress</option>
          <option value="review">Needs review</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
          <option value="scheduled">Scheduled</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <select
          aria-label="Sort jobs"
          value={workSort}
          onChange={(e) => setWorkSort(e.target.value)}
        >
          <option value="recent">Recently updated</option>
          <option value="oldest">Oldest first</option>
        </select>
      </div>
      <section className="jobs-workspace">
        <aside className="jobs-list" hidden={!!run || composeOpen}>
          <div className="jobs-list-heading">
            <h2>Work inbox</h2>
            {!!notifications?.unread.length && (
              <button
                className="jobs-mark-read"
                onClick={notifications.markAllRead}
              >
                Mark all read
              </button>
            )}
          </div>
          {!snapshot.jobs.length && (
            <div className="reference-job-empty">
              <h2>Good work starts with a clear goal.</h2>
              <p>
                Give Alex a task. Follow the progress and review the result
                here.
              </p>
              <button
                className="button primary"
                onClick={() => setComposeOpen(true)}
              >
                Create your first job
              </button>
            </div>
          )}
          {!!snapshot.jobs.length && !visibleJobs.length && (
            <p className="jobs-muted">
              No matching work. Try another search or status.
            </p>
          )}
          {visibleJobs.slice(inboxPage * 4, inboxPage * 4 + 4).map((job) => (
            <button
              key={job.id}
              className={job.id === run?.id ? "selected" : ""}
              data-status={job.status}
              onClick={() => {
                setSelected(job.id);
                setEditing(false);
                if (job.status === "completed")
                  notifications?.markRead([
                    {
                      id: job.id,
                      objective: job.objective,
                      updated_at: job.updated_at,
                    },
                  ]);
              }}
            >
              <span className="jobs-list-title">
                <span className="jobs-title-text" title={job.objective}>
                  {jobTitle(job.objective)}
                </span>
                {notifications?.unread.some(
                  (item) =>
                    item.id === job.id && item.updated_at === job.updated_at,
                ) && (
                  <span
                    className="jobs-unread-dot"
                    aria-label="Unread completion"
                    title="Newly completed job"
                  />
                )}
              </span>
              <p className="inbox-employee">
                {agents.find((a) => a.id === job.employee_id)?.name ||
                  "Your employee"}
              </p>
              <small>
                {statusLabels[statusFor(job)] || words(job.status)} ·{" "}
                {job.mode === "review" ? "Review" : "Autopilot"}
              </small>
            </button>
          ))}
          {visibleJobs.length > 4 && (
            <div className="market-pagination">
              <button
                disabled={!inboxPage}
                onClick={() => setInboxPage((v) => v - 1)}
              >
                Previous
              </button>
              <span>
                Page {inboxPage + 1} of {Math.ceil(visibleJobs.length / 4)}
              </span>
              <button
                disabled={(inboxPage + 1) * 4 >= visibleJobs.length}
                onClick={() => setInboxPage((v) => v + 1)}
              >
                Next
              </button>
            </div>
          )}
        </aside>
        {run && (
          <section className="jobs-panel jobs-activity">
            <button className="button" onClick={() => setSelected("")}>
              Back to work inbox
            </button>
            <div className="jobs-activity-heading">
              <h2>
                {agents.find((a) => a.id === run.employee_id)?.name ||
                  "Your employee"}
                ’s activity
              </h2>
              <span className="jobs-status">
                {reviewConfirmed
                  ? "Preview confirmed"
                  : statusLabels[statusFor(run)] || words(run.status)}
              </span>
            </div>
            <p className="jobs-objective-title">{jobTitle(run.objective)}</p>
            <details className="jobs-objective">
              <summary>View full request</summary>
              <p>{run.objective}</p>
            </details>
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
              {run.status === "blocked" &&
                !budgetBlocked &&
                !reviewConfirmed && (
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
            {run.error && !budgetBlocked && !reviewConfirmed && (
              <p className="jobs-error">{run.error}</p>
            )}
            {run.definition?.limits.externalActions === 0 && (
              <p className="jobs-muted">
                Read-only verification: external writes are disabled for this
                job.
              </p>
            )}
            {campaignPreview?.complete && <MailPolicyNotice id={run.id} />}
            {campaignPreview && (
              <CampaignReview
                key={`campaign:${run.id}`}
                preview={campaignPreview}
                employeeName={activeEmployee?.name || "Your employee"}
                busy={busy}
                budget={
                  budgetBlocked && activeEmployee
                    ? { limit: activeEmployee.toolLimit, used: run.tool_calls }
                    : undefined
                }
                onContinue={
                  budgetBlocked &&
                  activeEmployee &&
                  activeEmployee.toolLimit < 10
                    ? () => void continueCampaignReading()
                    : undefined
                }
                onConfirm={
                  campaignConfirmation
                    ? () =>
                        void act({
                          action: "approve",
                          id: run.id,
                          expectedHash: run.state.pendingHash,
                        })
                    : undefined
                }
                onReject={
                  campaignConfirmation
                    ? () =>
                        void act({
                          action: "reject",
                          id: run.id,
                          expectedHash: run.state.pendingHash,
                        })
                    : undefined
                }
                confirmed={reviewConfirmed}
              />
            )}
            {pending && !campaignConfirmation && (
              <div className="jobs-review">
                <h3>
                  <ShieldCheck size={18} />{" "}
                  {campaignConfirmation
                    ? "Confirm complete campaign preview"
                    : "Review proposed change"}
                </h3>
                {campaignConfirmation ? (
                  <p>
                    Review the full recipient list and exact message text above.
                    Confirming this preview does not send emails or authorize
                    delivery.
                  </p>
                ) : (
                  <p>
                    {words(pending.toolkit)} · Account {pending.accountId}
                  </p>
                )}
                {!campaignConfirmation && (
                  <p>
                    <strong>Proposed action:</strong>{" "}
                    {words(
                      pending.tool.split("_").slice(1).join("_"),
                    ).toLowerCase()}
                  </p>
                )}
                {!campaignConfirmation &&
                  Object.entries(pending.args)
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
                              setEdited((v) => ({
                                ...v,
                                [key]: e.target.value,
                              }))
                            }
                          />
                        ) : (
                          <ApprovalValue value={value} />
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
                {!editing && !!jobApprovalRule(pending) && (
                  <JobScopeApproval
                    key={`${run.id}:${run.state.pendingHash}`}
                    job={run}
                    disabled={busy}
                    onApprove={act}
                  />
                )}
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
                        {campaignConfirmation
                          ? "Confirm preview only"
                          : pending.batch
                            ? "Approve this exact batch"
                            : "Approve once"}
                      </button>
                      {!campaignConfirmation && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            setEdited(pending.args);
                            setEditing(true);
                          }}
                        >
                          Edit
                        </button>
                      )}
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
            {campaignPreview ? (
              <details className="jobs-review-history">
                <summary>
                  Activity history <span>{feed.length} events</span>
                </summary>
                <ol className="jobs-feed">
                  {feed.map((e) => (
                    <li key={e.id}>
                      <span>{e.message}</span>
                      <time>{new Date(e.created_at).toLocaleTimeString()}</time>
                    </li>
                  ))}
                </ol>
              </details>
            ) : (
              <>
                <ol className="jobs-feed">
                  {feed.map((e) => (
                    <li key={e.id}>
                      <span>{e.message}</span>
                      <time>{new Date(e.created_at).toLocaleTimeString()}</time>
                    </li>
                  ))}
                </ol>
              </>
            )}
            <details
              key={`inspect:${run.id}`}
              onToggle={(e) => setInspectOpen(e.currentTarget.open)}
            >
              <summary>Advanced execution details</summary>
              <p>Run {run.id}</p>
              <p>
                Gemini requests: {run.model_calls} · Tool calls:{" "}
                {run.tool_calls} · External actions: {run.external_actions}
              </p>
              {inspectOpen && (
                <pre>
                  {JSON.stringify(
                    snapshot.steps.filter((s) => s.job_id === run.id),
                    null,
                    2,
                  )}
                </pre>
              )}
            </details>
          </section>
        )}
      </section>
    </div>
  );
}

function ApprovalValue({ value }: { value: unknown }) {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return <div className="au-approval-value">{String(value)}</div>;
  if (value === null) return <span>Not specified</span>;
  if (Array.isArray(value))
    return (
      <ul className="au-approval-values">
        {value.map((item, i) => (
          <li key={i}>
            <ApprovalValue value={item} />
          </li>
        ))}
      </ul>
    );
  if (typeof value === "object")
    return (
      <dl className="au-approval-fields">
        {Object.entries(value).map(([key, item]) => (
          <div key={key}>
            <dt>{words(key)}</dt>
            <dd>
              <ApprovalValue value={item} />
            </dd>
          </div>
        ))}
      </dl>
    );
  return null;
}
