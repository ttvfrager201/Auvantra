"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Plus,
  ArrowUp,
  ArrowDown,
  Play,
  Pause,
  GitBranch,
  Sparkles,
  Bell,
  ChevronRight,
  Trash2,
  Clock3,
  CheckCheck,
  CircleAlert,
  Mail,
  Wallet,
  ChartNoAxesColumnIncreasing,
  FolderOpen,
  ShieldCheck,
  WandSparkles,
  CheckCircle2,
  CircleDashed,
  Eye,
  LoaderCircle,
} from "lucide-react";
import type { Agent } from "@/lib/types";
import {
  definitionSchema,
  type Definition,
  type Step,
} from "@/lib/workflows/schema";
import { UniversalToolResult } from "./universal-tool-result";
import { AlexAvatar } from "./alex-avatar";
import type { NormalizedResult } from "@/lib/tool-result";
type W = {
  id: string;
  name: string;
  status: string;
  version: number;
  next_at: number | null;
  definition: string;
  user_id: string;
  employee_id: string;
};
type R = {
  id: string;
  workflow_id: string;
  status: string;
  cursor: number;
  version: number;
  created_at: number;
  finished_at: number | null;
  error: string | null;
};
type A = {
  id: string;
  run_id: string;
  position: number;
  status: string;
  action: string;
  expires_at: number;
};
type S = {
  run_id: string;
  position: number;
  employee_id: string;
  status: string;
  action: string | null;
  output: string | null;
};
type N = {
  id: string;
  kind: string;
  message: string;
  created_at: number;
  read_at: number | null;
};
type Snapshot = {
  worker?: { available: boolean; error: string | null };
  agentSteps?: {
    run_id: string;
    position: number;
    step: string;
    explanation: string;
  }[];
  summaries?: { run_id: string; summary: string }[];
  workflows: W[];
  runs: R[];
  approvals: A[];
  steps: S[];
  notifications: N[];
};
const when = (n: number | null) => (n ? new Date(n).toLocaleString() : "—");
const fresh = (employeeId: string): Definition => ({
  name: "New workflow",
  execution: "agent",
  approvalMode: "manual",
  limits: { steps: 20, modelCalls: 80, toolCalls: 20, runtimeMs: 900000 },
  purpose: "",
  originalObjective: "",
  instructions: [],
  accounts: [],
  employeeId,
  trigger: "manual",
  steps: [],
  retries: 2,
});
const newStep = (employeeId: string): Step => ({
  name: "New step",
  employeeId,
  toolkit: "github",
  instruction: "Retrieve relevant records",
  arguments: {},
  approval: false,
});
export function Workflows({
  agents,
  owner,
}: {
  agents: Agent[];
  owner: boolean;
}) {
  const [data, setData] = useState<Snapshot>({
    workflows: [],
    runs: [],
    approvals: [],
    steps: [],
    notifications: [],
  });
  const [apps, setApps] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<{ id: string; slug: string }[]>([]);
  const [filter, setFilter] = useState("All");
  const [stage, setStage] = useState(0);
  useEffect(() => {
    document.querySelector(".ao-content")?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [stage]);
  const [manualEditing, setManualEditing] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [reviewId, setReviewId] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Definition>();
  const [editId, setEditId] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [autoConfirmed, setAutoConfirmed] = useState(false);
  const [destinations, setDestinations] = useState("");
  const materialDefinition = draft
    ? JSON.stringify({ ...draft, authorization: undefined })
    : "";
  useEffect(() => {
    setAutoConfirmed(false);
  }, [materialDefinition]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [triggerSlug, setTriggerSlug] = useState("");
  const [triggerAccount, setTriggerAccount] = useState("");
  const [triggerConfig, setTriggerConfig] = useState("{}");
  const [editorRevision, setEditorRevision] = useState(0);
  const [jsonErrors, setJsonErrors] = useState<Record<string, boolean>>({});
  const invalidJson = Object.values(jsonErrors).some(Boolean);
  const jsonValidity = (key: string, invalid: boolean) =>
    setJsonErrors((previous) => ({ ...previous, [key]: invalid }));
  const refresh = useCallback(async () => {
    const response = await fetch("/api/workflows", { cache: "no-store" });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Could not load workflows.");
    setData(result);
    setLoaded(true);
  }, []);
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
    void fetch("/api/integrations?statusOnly=1")
      .then((r) => r.json())
      .then((d) => {
        setApps(d.connected || []);
        setAccounts(d.accounts || []);
      })
      .catch(() => {});
    const timer = setInterval(
      () => void refresh().catch((e) => setError(e.message)),
      5000,
    );
    return () => clearInterval(timer);
  }, [refresh]);
  async function command(body: unknown) {
    const response = await fetch("/api/workflows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Workflow request failed.");
    return result;
  }
  async function act(body: unknown) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await command(body);
      await refresh();
      return result;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }
  const workflow = data.workflows.find((w) => w.id === selected);
  const definition = workflow
    ? definitionSchema.parse(JSON.parse(workflow.definition))
    : undefined;
  const runs = data.runs.filter((r) => r.workflow_id === selected);
  const pending = data.approvals.filter(
    (a) => a.status === "pending" && a.expires_at > Date.now(),
  );
  const changeStep = (i: number, change: Partial<Step>) =>
    setDraft(
      (d) =>
        d && {
          ...d,
          steps: d.steps.map((s, n) => (n === i ? { ...s, ...change } : s)),
        },
    );
  async function save(activate = false) {
    if (!draft || invalidJson) return;
    if (draft.approvalMode === "automatic" && !autoConfirmed) {
      setError(
        "Confirm this workflow’s automatic authorization before saving.",
      );
      return;
    }
    const validated = definitionSchema.safeParse(draft);
    if (!validated.success) {
      setError(validated.error.issues.map((i) => i.message).join(" · "));
      return;
    }
    const saved = await act({
      action: "save",
      id: editId,
      definition: validated.data,
      confirmAutomatic: autoConfirmed,
    });
    if (saved) {
      setEditId(saved.id);
      if (activate && !(await act({ action: "activate", id: saved.id }))) return;
      setSelected(saved.id);
      setDraft(undefined);
      setEditId(undefined);
    }
  }
  const employeeFor = (id: string) => agents.find((a) => a.id === id);
  const employeeName = (id: string) =>
    employeeFor(id)?.name || "Archived employee";
  const pendingWorkflows = new Set(
    pending
      .map((a) => data.runs.find((r) => r.id === a.run_id)?.workflow_id)
      .filter(Boolean),
  );
  const latestFailed = new Set(
    data.workflows
      .filter(
        (w) =>
          data.runs.find((r) => r.workflow_id === w.id)?.status === "failed",
      )
      .map((w) => w.id),
  );
  const attention = new Set([...pendingWorkflows, ...latestFailed]);
  const visible = data.workflows.filter(
    (w) =>
      filter === "All" ||
      (filter === "Active" && w.status === "active") ||
      (filter === "Paused" && w.status === "paused") ||
      (filter === "Needs approval" && pendingWorkflows.has(w.id)),
  );
  const currentRun =
    runs.find((r) => r.id === selectedRunId) ||
    runs.find((r) => r.status === "waiting_approval") ||
    runs[0];
  const currentSteps = data.steps
    .filter((s) => s.run_id === currentRun?.id)
    .sort((a, b) => a.position - b.position);
  const currentApprovals = data.approvals.filter(
    (a) => a.run_id === currentRun?.id,
  );
  function createDraft() {
    setStage(0);
    setSelected(undefined);
    setAutoConfirmed(false);
    setDraft(
      fresh(
        agents.find((a) => a.name.toLowerCase() === "alex")?.id ||
          agents[0]?.id ||
          "",
      ),
    );
    setEditId(undefined);
    setManualEditing(false);
    setJsonErrors({});
    setEditorRevision((v) => v + 1);
  }
  function editWorkflow() {
    setStage(1);
    if (!workflow || !definition) return;
    setDraft(definition);
    setAutoConfirmed(false);
    setDestinations(
      definition.authorization?.scopes
        .flatMap((s) => s.recipients)
        .join(", ") || "",
    );
    setEditId(workflow.id);
    setManualEditing(true);
    setJsonErrors({});
    setEditorRevision((v) => v + 1);
  }
  function reviewApproval(id: string) {
    setReviewId(id);
    requestAnimationFrame(() => {
      const panel = document.getElementById(`approval-${id}`);
      panel?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      panel?.focus();
    });
  }
  return (
    <section className="wf-page">
      {data.worker && !data.worker.available && (
        <p role="alert" className="wf-error">
          {data.worker.error}
        </p>
      )}
      {!draft && (
        <section className="wf-overview">
          <header className="wf-header">
            <div>
              <h1>Turn work into a routine</h1>
              <p>
                Give recurring work a reliable routine. You choose the
                permissions.
              </p>
            </div>
            {owner && (
              <button
                className="wf-primary"
                aria-label="Create workflow"
                disabled={busy || !agents.length}
                onClick={createDraft}
              >
                <Plus size={16} />
                Create automation
              </button>
            )}
          </header>
          {error && (
            <div className="wf-error" role="alert">
              {error}
            </div>
          )}
          <div className="wf-control-dock">
            <div
              className="wf-filters"
              role="group"
              aria-label="Filter workflows"
            >
              {["All", "Active", "Paused", "Needs approval"].map((item) => (
                <button
                  key={item}
                  aria-pressed={filter === item}
                  onClick={() => setFilter(item)}
                >
                  {item}
                </button>
              ))}
            </div>
            {data.workflows.length > 0 && (
              <div className="wf-dock-summary" aria-label="Workflow status summary">
                <span className="wf-dock-stat">
                  <span className="wf-stat-dot is-active" aria-hidden="true" />
                  <strong>
                    {data.workflows.filter((w) => w.status === "active").length}
                  </strong>{" "}
                  active
                </span>
                {pendingWorkflows.size > 0 && (
                  <span className="wf-dock-stat is-attention">
                    <span className="wf-stat-dot is-pending" aria-hidden="true" />
                    <strong>{pendingWorkflows.size}</strong> waiting approval
                  </span>
                )}
              </div>
            )}
          </div>
        </section>
      )}
      {draft && (
        <section
          className="wf-panel wf-editor"
          aria-label="Workflow editor"
          data-stage={stage}
        >
          <ol
            className="routine-progress"
            aria-label="Workflow creation progress"
          >
            {[
              "Describe the goal",
              "Shape the routine",
              "Configure execution",
              "Review & activate",
            ].map((title, i) => (
              <li
                key={title}
                aria-current={stage === i ? "step" : undefined}
                data-state={
                  i < stage ? "done" : stage === i ? "current" : "upcoming"
                }
              >
                <span>{i + 1}</span>
                {title}
              </li>
            ))}
          </ol>
          <div className="wf-section-head">
            <h2 className="wf-creator-heading">
              <AlexAvatar
                size={34}
                name={employeeName(draft.employeeId)}
                role={employeeFor(draft.employeeId)?.role}
                status={busy ? "thinking" : "active"}
              />
              {editId ? "Edit with" : "Create with"}{" "}
              {employeeName(draft.employeeId)}
            </h2>
            <button
              className="wf-text-button"
              onClick={() => setDraft(undefined)}
            >
              Close
            </button>
          </div>
          <div hidden={stage !== 0}>
            <h2 className="routine-title">Give a routine to your AI team.</h2>
            <p className="wf-muted">
              Describe what you want your AI employee to do.{" "}
              {employeeName(draft.employeeId)} will build the workflow.
            </p>
            <div className="wf-natural">
              <label className="sr-only" htmlFor="workflow-prompt">
                Describe a process
              </label>
              <textarea
                id="workflow-prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Every morning at 8 AM, check important customer emails, create Monday.com tasks, and send me a summary."
              />
              <div className="wf-app-tags">
                {apps.map((app) => (
                  <span key={app}>{appName(app)}</span>
                ))}
                <span>{employeeName(draft.employeeId)}</span>
              </div>
              {!apps.length && (
                <p className="wf-muted">
                  Connect an app in{" "}
                  <Link href="/dashboard/integrations">Integrations</Link> to
                  generate a connected workflow.
                </p>
              )}
              <button
                className="wf-primary wf-wide"
                disabled={busy || prompt.trim().length < 10 || !apps.length}
                onClick={async () => {
                  const proposal = await act({
                    action: "propose",
                    prompt,
                    employeeId: draft.employeeId,
                    existing: draft.steps.length ? draft : undefined,
                    workflowId: editId,
                  });
                  if (proposal) {
                    setDraft(definitionSchema.parse(proposal));
                    setEditId(proposal.draftId);
                    setAutoConfirmed(false);
                    setPrompt("");
                    setJsonErrors({});
                    setEditorRevision((v) => v + 1);
                    setManualEditing(false);
                    setStage(1);
                  }
                }}
              >
                {busy ? (
                  <LoaderCircle size={17} className="wf-spin" />
                ) : (
                  <WandSparkles size={17} />
                )}{" "}
                {busy
                  ? "Working…"
                  : draft.steps.length
                    ? "Refine workflow"
                    : "Generate workflow"}
              </button>
            </div>
            <div className="routine-examples">
              {[
                "Summarize important emails every morning",
                "Review new issues and prepare a weekly report",
                "Organize new requests into a task list",
              ].map((example) => (
                <button key={example} onClick={() => setPrompt(example)}>
                  {example}
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
            <button
              onClick={() => {
                setStage(1);
                setManualEditing(true);
              }}
            >
              Build a routine manually
            </button>
          </div>
          {stage === 1 && !manualEditing && (
            <div className="routine-preview">
              <h2>{draft.name}</h2>
              <WorkflowTimeline agents={agents} definition={draft} />
              <button onClick={() => setManualEditing(true)}>Edit steps</button>
            </div>
          )}
          <div className="wf-manual">
            <div hidden={stage !== 2}>
              <h2>When and how should this run?</h2>{" "}
              <label>
                Approval mode
                <select
                  value={draft.approvalMode}
                  onChange={(e) => {
                    setAutoConfirmed(false);
                    setDraft({
                      ...draft,
                      approvalMode: e.target
                        .value as Definition["approvalMode"],
                      authorization: undefined,
                    });
                  }}
                >
                  <option value="manual">Manual Approval</option>
                  <option value="automatic">Automatic Execution</option>
                </select>
              </label>
              <p className="wf-muted">
                {draft.approvalMode === "manual"
                  ? "Alex prepares actions and asks before making changes."
                  : "Alex can perform authorized routine actions automatically. Sensitive and unlisted actions still require approval."}
              </p>
              {draft.approvalMode === "automatic" && (
                <div className="wf-proposal">
                  <label>
                    Allowed email recipients or project destinations (comma
                    separated)
                    <input
                      value={destinations}
                      onChange={(e) => {
                        setDestinations(e.target.value);
                        setAutoConfirmed(false);
                        setDraft({ ...draft, authorization: undefined });
                      }}
                    />
                  </label>
                  <p className="wf-muted">
                    Applies only to this workflow’s assigned employees and
                    current connected accounts. Routine email replies and task
                    creation only. Review and confirm again after editing.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={autoConfirmed}
                      onChange={(e) => {
                        setAutoConfirmed(e.target.checked);
                        const routine: Record<string, string[]> = {
                          gmail: ["GMAIL_SEND_EMAIL", "GMAIL_REPLY_TO_THREAD"],
                          github: ["GITHUB_CREATE_ISSUE"],
                          monday: ["MONDAY_CREATE_ITEM", "MONDAY_CREATE_TASK"],
                          todoist: ["TODOIST_CREATE_TASK"],
                          asana: ["ASANA_CREATE_TASK"],
                          trello: ["TRELLO_CREATE_TASK"],
                        };
                        const scopes = draft.steps.flatMap((s) =>
                          accounts
                            .filter(
                              (a) => a.slug === s.toolkit && routine[s.toolkit],
                            )
                            .map((a) => ({
                              employeeId: s.employeeId,
                              toolkit: s.toolkit,
                              accountId: a.id,
                              tools: routine[s.toolkit],
                              recipients: destinations
                                .split(",")
                                .map((v) => v.trim())
                                .filter(Boolean),
                            })),
                        );
                        setDraft({
                          ...draft,
                          authorization:
                            e.target.checked && scopes.length
                              ? { confirmed: true, scopes }
                              : undefined,
                        });
                      }}
                    />{" "}
                    I authorize these routine actions for this workflow and
                    these destinations.
                  </label>
                </div>
              )}
              <div className="wf-fields">
                <label>
                  Name
                  <input
                    value={draft.name}
                    onChange={(e) =>
                      setDraft({ ...draft, name: e.target.value })
                    }
                  />
                </label>
                <label>
                  Supervisor
                  <select
                    value={draft.employeeId}
                    onChange={(e) =>
                      setDraft({ ...draft, employeeId: e.target.value })
                    }
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Trigger
                  <select
                    aria-label="Trigger"
                    value={draft.trigger}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        trigger: e.target.value as Definition["trigger"],
                        schedule:
                          e.target.value === "scheduled"
                            ? draft.schedule || {
                                kind: "daily",
                                timezone:
                                  Intl.DateTimeFormat().resolvedOptions()
                                    .timeZone,
                                hour: 9,
                                minute: 0,
                                weekday: 5,
                                day: 1,
                                minutes: 60,
                              }
                            : undefined,
                      })
                    }
                  >
                    <option value="manual">Manual</option>
                    <option value="scheduled">Scheduled</option>
                    <option value="event">App event</option>
                  </select>
                </label>
              </div>
              {draft.trigger === "scheduled" && draft.schedule && (
                <label>
                  Timezone
                  <input
                    value={draft.schedule.timezone}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        schedule: {
                          ...draft.schedule!,
                          timezone: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              )}
              {draft.trigger === "scheduled" && draft.schedule && (
                <div className="wf-fields">
                  <label>
                    Schedule frequency
                    <select
                      aria-label="Schedule frequency"
                      value={draft.schedule.kind}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          schedule: {
                            ...draft.schedule!,
                            kind: e.target.value as "daily",
                          },
                        })
                      }
                    >
                      {["daily", "weekly", "monthly", "interval"].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  {draft.schedule.kind === "interval" ? (
                    <label>
                      Every N minutes
                      <input
                        type="number"
                        min={5}
                        value={draft.schedule.minutes}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            schedule: {
                              ...draft.schedule!,
                              minutes: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </label>
                  ) : (
                    <>
                      <label>
                        Hour (selected timezone)
                        <input
                          type="number"
                          min={0}
                          max={23}
                          value={draft.schedule.hour}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              schedule: {
                                ...draft.schedule!,
                                hour: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        Minute
                        <input
                          type="number"
                          min={0}
                          max={59}
                          value={draft.schedule.minute}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              schedule: {
                                ...draft.schedule!,
                                minute: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                    </>
                  )}
                  {draft.schedule.kind === "weekly" && (
                    <label>
                      Day
                      <select
                        value={draft.schedule.weekday}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            schedule: {
                              ...draft.schedule!,
                              weekday: Number(e.target.value),
                            },
                          })
                        }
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
                  {draft.schedule.kind === "monthly" && (
                    <label>
                      Day of month (1–28)
                      <input
                        type="number"
                        min={1}
                        max={28}
                        value={draft.schedule.day}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            schedule: {
                              ...draft.schedule!,
                              day: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </label>
                  )}
                </div>
              )}
              <details className="routine-advanced">
                <summary>Advanced execution settings</summary>
                <div className="wf-fields">
                  {" "}
                  <label>
                    Execution strategy
                    <select
                      value={draft.execution}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          execution: e.target.value as Definition["execution"],
                        })
                      }
                    >
                      <option value="agent">
                        AI employee: decide from results
                      </option>
                      <option value="sequential">
                        Advanced: exact ordered steps
                      </option>
                    </select>
                  </label>
                  <label>
                    Read retries
                    <input
                      type="number"
                      min={0}
                      max={5}
                      value={draft.retries}
                      onChange={(e) =>
                        setDraft({ ...draft, retries: Number(e.target.value) })
                      }
                    />
                  </label>
                </div>
                <label>
                  Purpose
                  <textarea
                    value={draft.purpose}
                    onChange={(e) =>
                      setDraft({ ...draft, purpose: e.target.value })
                    }
                  />
                </label>
              </details>
            </div>
            <div hidden={stage !== 1 || !manualEditing}>
              <h3>Build your routine</h3>
              <p className="wf-muted">
                Choose an employee and app for each step. Add up to 20 steps.
              </p>
              {draft.steps.map((s, i) => (
                <div className="wf-step" key={i}>
                  <div className="wf-section-head">
                    <strong>
                      {i + 1}. {s.name}
                    </strong>
                    <div className="ao-step-order">
                      <button
                        type="button"
                        aria-label={`Move step ${i + 1} up`}
                        disabled={i === 0}
                        onClick={() => {
                          const steps = [...draft.steps];
                          [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]];
                          setDraft({ ...draft, steps });
                          setJsonErrors({});
                          setEditorRevision((v) => v + 1);
                        }}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move step ${i + 1} down`}
                        disabled={i === draft.steps.length - 1}
                        onClick={() => {
                          const steps = [...draft.steps];
                          [steps[i], steps[i + 1]] = [steps[i + 1], steps[i]];
                          setDraft({ ...draft, steps });
                          setJsonErrors({});
                          setEditorRevision((v) => v + 1);
                        }}
                      >
                        <ArrowDown size={15} />
                      </button>
                    </div>
                    <button
                      aria-label={`Remove step ${i + 1}`}
                      onClick={() => {
                        setDraft({
                          ...draft,
                          steps: draft.steps.filter((_, n) => n !== i),
                        });
                        setJsonErrors({});
                        setEditorRevision((v) => v + 1);
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <div className="wf-fields">
                    <label>
                      Step name
                      <input
                        value={s.name}
                        onChange={(e) =>
                          changeStep(i, { name: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Employee
                      <select
                        value={s.employeeId}
                        onChange={(e) =>
                          changeStep(i, { employeeId: e.target.value })
                        }
                      >
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Connected app
                      <select
                        value={s.toolkit}
                        onChange={(e) =>
                          changeStep(i, {
                            toolkit: e.target.value,
                            tool: undefined,
                          })
                        }
                      >
                        {Array.from(new Set([...apps, s.toolkit])).map((a) => (
                          <option key={a}>{a}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    Instruction
                    <textarea
                      value={s.instruction}
                      onChange={(e) =>
                        changeStep(i, { instruction: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Operation
                    <select
                      value={s.processing?.operation || "integration"}
                      onChange={(e) =>
                        changeStep(i, {
                          processing:
                            e.target.value === "integration"
                              ? undefined
                              : {
                                  operation: e.target.value as NonNullable<
                                    typeof s.processing
                                  >["operation"],
                                  input:
                                    i > 0
                                      ? { $ref: `steps.${i - 1}.data` }
                                      : { $ref: "event" },
                                  path: "",
                                  operator: "eq",
                                  ...(e.target.value === "semantic"
                                    ? { outputSchema: { type: "object" } }
                                    : {}),
                                },
                        })
                      }
                    >
                      <option value="integration">Connected app action</option>
                      <option value="semantic">
                        Extract, classify, or summarize with AI
                      </option>
                      <option value="select">Select data</option>
                      <option value="filter">Filter records</option>
                      <option value="compare">Compare values</option>
                      <option value="sum">Sum values</option>
                    </select>
                  </label>
                  {s.processing && (
                    <JsonEditor
                      key={`processing-${editorRevision}-${i}-${s.processing.operation}`}
                      label="Processing input, rules, and output schema"
                      value={s.processing}
                      onValidityChange={(invalid) =>
                        jsonValidity(`processing-${i}`, invalid)
                      }
                      onChange={(value) =>
                        changeStep(i, {
                          processing: value as typeof s.processing,
                        })
                      }
                    />
                  )}
                  <label className="wf-check">
                    <input
                      type="checkbox"
                      checked={s.approval}
                      onChange={(e) =>
                        changeStep(i, { approval: e.target.checked })
                      }
                    />
                    Require approval checkpoint
                  </label>
                  <details>
                    <summary>Tool, arguments, and condition</summary>
                    <label>
                      Exact Composio tool slug (optional)
                      <input
                        placeholder="Leave empty for relevant tool discovery"
                        value={s.tool || ""}
                        onChange={(e) =>
                          changeStep(i, { tool: e.target.value || undefined })
                        }
                      />
                    </label>
                    <JsonEditor
                      key={`args-${editorRevision}-${i}`}
                      label="Arguments (JSON; empty lets Gemini prepare parameters)"
                      value={s.arguments}
                      onValidityChange={(invalid) =>
                        jsonValidity(`args-${i}`, invalid)
                      }
                      onChange={(v) =>
                        changeStep(i, {
                          arguments: v as Record<string, unknown>,
                        })
                      }
                    />
                    {i > 0 && (
                      <>
                        <label className="wf-check">
                          <input
                            type="checkbox"
                            checked={!!s.condition}
                            onChange={(e) =>
                              changeStep(i, {
                                condition: e.target.checked
                                  ? {
                                      step: i - 1,
                                      path: "successful",
                                      equals: true,
                                    }
                                  : undefined,
                              })
                            }
                          />
                          Run only when an earlier result matches
                        </label>
                        {s.condition && (
                          <>
                            <label>
                              Earlier step
                              <select
                                value={s.condition.step}
                                onChange={(e) =>
                                  changeStep(i, {
                                    condition: {
                                      ...s.condition!,
                                      step: Number(e.target.value),
                                    },
                                  })
                                }
                              >
                                {draft.steps.slice(0, i).map((v, n) => (
                                  <option key={n} value={n}>
                                    {n + 1}. {v.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label>
                              Result field path
                              <input
                                value={s.condition.path}
                                onChange={(e) =>
                                  changeStep(i, {
                                    condition: {
                                      ...s.condition!,
                                      path: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                            <JsonEditor
                              key={`condition-${editorRevision}-${i}`}
                              label="Expected value (JSON scalar)"
                              value={s.condition.equals}
                              onValidityChange={(invalid) =>
                                jsonValidity(`condition-${i}`, invalid)
                              }
                              onChange={(v) =>
                                changeStep(i, {
                                  condition: {
                                    ...s.condition!,
                                    equals: v as string,
                                  },
                                })
                              }
                            />
                          </>
                        )}
                      </>
                    )}
                  </details>
                </div>
              ))}
              <div className="wf-actions">
                <button
                  disabled={draft.steps.length >= 20}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      steps: [
                        ...draft.steps,
                        {
                          ...newStep(draft.employeeId),
                          toolkit: apps[0] || "github",
                        },
                      ],
                    })
                  }
                >
                  <Plus size={15} />
                  Add step
                </button>
              </div>
            </div>
          </div>
          {stage === 3 && (
            <div className="routine-review">
              <h2>{draft.name}</h2>
              <p>{draft.purpose}</p>
              <dl>
                <div>
                  <dt>Employee</dt>
                  <dd className="routine-review-owner">
                    <AlexAvatar
                      size={20}
                      name={employeeName(draft.employeeId)}
                      role={employeeFor(draft.employeeId)?.role}
                    />
                    {employeeName(draft.employeeId)}
                  </dd>
                </div>
                <div>
                  <dt>Schedule</dt>
                  <dd>{scheduleDescription(draft)}</dd>
                </div>
                <div>
                  <dt>Connected apps</dt>
                  <dd>
                    {Array.from(
                      new Set(draft.steps.map((s) => appName(s.toolkit))),
                    ).join(", ") || "No apps selected"}
                  </dd>
                </div>
                <div>
                  <dt>Approval policy</dt>
                  <dd>
                    {draft.approvalMode === "manual"
                      ? "Ask before making changes"
                      : "Authorized routine actions only"}
                  </dd>
                </div>
              </dl>
              <WorkflowTimeline agents={agents} definition={draft} />
            </div>
          )}
          {error && (
            <p className="wf-error" role="alert">
              {error}
            </p>
          )}
          <footer className="routine-footer">
            <button disabled={busy} onClick={() => setDraft(undefined)}>
              Cancel
            </button>
            <span>Step {stage + 1} of 4</span>
            {stage > 0 && (
              <button disabled={busy} onClick={() => setStage(stage - 1)}>
                Back
              </button>
            )}
            {stage > 0 && stage < 3 && (
              <button
                className="wf-primary"
                disabled={busy || invalidJson || !draft.steps.length}
                onClick={() => setStage(stage + 1)}
              >
                Continue
              </button>
            )}
            {stage === 3 && (
              <>
                <button
                  disabled={busy || invalidJson}
                  onClick={() => void save()}
                >
                  Save draft for review
                </button>
                <button
                  className="wf-primary"
                  disabled={busy || invalidJson}
                  onClick={() => void save(true)}
                >
                  {busy ? "Saving..." : "Create and activate"}
                </button>
              </>
            )}
          </footer>
        </section>
      )}

      {!draft && (
        <div
          className={`wf-workspace ${workflow && definition ? "has-selection" : ""}`}
        >
          <div className="wf-workflow-list" aria-label="Your workflows">
            {!loaded ? (
              <p className="wf-muted" role="status">
                Loading workflows…
              </p>
            ) : !visible.length ? (
              <div className="wf-empty">
                <div className="wf-empty-crest" aria-hidden="true">
                  <AlexAvatar
                    size={46}
                    name={
                      agents.find((a) => a.name.toLowerCase() === "alex")
                        ?.name ||
                      agents[0]?.name ||
                      "Alex"
                    }
                    role={
                      agents.find((a) => a.name.toLowerCase() === "alex")
                        ?.role ||
                      agents[0]?.role ||
                      "Supervisor"
                    }
                    status="active"
                  />
                  <span className="wf-empty-emblem">
                    <GitBranch size={18} />
                  </span>
                </div>
                <h2>
                  {data.workflows.length
                    ? "No matching workflows"
                    : "Your next workflow starts here"}
                </h2>
                <p>
                  {data.workflows.length
                    ? "Choose another filter to see your workflows."
                    : "Describe a process, connect your apps, and let your team take it from there."}
                </p>
                {!data.workflows.length && (
                  <div
                    className="routine-sample"
                    aria-label="How a routine works"
                  >
                    <span className="routine-sample-node">
                      <span className="routine-sample-icon">
                        <Clock3 size={16} />
                      </span>
                      <span>Choose a trigger</span>
                    </span>
                    <span className="routine-connector" aria-hidden="true">
                      <ChevronRight size={14} />
                    </span>
                    <span className="routine-sample-node">
                      <span className="routine-sample-icon">
                        <Mail size={16} />
                      </span>
                      <span>Work in your apps</span>
                    </span>
                    <span className="routine-connector" aria-hidden="true">
                      <ChevronRight size={14} />
                    </span>
                    <span className="routine-sample-node">
                      <span className="routine-sample-icon">
                        <ShieldCheck size={16} />
                      </span>
                      <span>Review the result</span>
                    </span>
                  </div>
                )}
                {owner && !!agents.length && !data.workflows.length && (
                  <button className="wf-primary" onClick={createDraft}>
                    <Sparkles size={17} /> Create with Alex
                  </button>
                )}
                {!agents.length && (
                  <Link href="/dashboard/agents">
                    Create an AI employee to get started →
                  </Link>
                )}
              </div>
            ) : (
              visible.map((w) => {
                const d = JSON.parse(w.definition) as Definition;
                const emp = employeeFor(d.employeeId);
                const last = data.runs.find((r) => r.workflow_id === w.id);
                const badge = pendingWorkflows.has(w.id)
                  ? "waiting_approval"
                  : latestFailed.has(w.id)
                    ? "failed"
                    : w.status;
                return (
                  <button
                    className={`wf-workflow ${selected === w.id ? "is-selected" : ""}`}
                    key={w.id}
                    aria-expanded={selected === w.id}
                    onClick={() => {
                      setSelected(w.id);
                      setSelectedRunId(undefined);
                      setReviewId(undefined);
                      setDraft(undefined);
                    }}
                  >
                    <span className="wf-card-top">
                      <span className="wf-app-icon">
                        <AppIcon
                          toolkit={
                            d.steps.find((s) =>
                              /gusto|quickbooks|payroll/.test(s.toolkit),
                            )?.toolkit || d.steps[0]?.toolkit
                          }
                        />
                      </span>
                      <span className="wf-card-copy">
                        <strong>{w.name}</strong>
                        <span>
                          {d.approvalMode === "automatic"
                            ? "Automatic Execution · "
                            : "Manual Approval · "}
                          {d.purpose ||
                            d.steps[0]?.instruction ||
                            "A workflow for your AI team"}
                        </span>
                      </span>
                      <span className={`wf-badge ${badge}`}>
                        {badge === "waiting_approval"
                          ? "Needs approval"
                          : statusLabel(badge)}
                      </span>
                      <ChevronRight size={17} className="wf-card-chevron" />
                    </span>
                    <span className="workflow-mini-steps">
                      {d.steps.slice(0, 3).map((step, i) => (
                        <span key={i}>
                          <AppIcon toolkit={step.toolkit} />
                          {step.name}
                        </span>
                      ))}
                      {d.steps.length > 3 && (
                        <span>+{d.steps.length - 3} steps</span>
                      )}
                    </span>
                    <span className="wf-card-meta">
                      <span className="wf-card-owner">
                        <AlexAvatar
                          size={18}
                          name={emp?.name || "Archived employee"}
                          role={emp?.role}
                        />
                        <span>
                          {[
                            ...new Set(d.steps.map((s) => appName(s.toolkit))),
                            employeeName(d.employeeId),
                          ].join(" · ")}
                        </span>
                      </span>
                      <span>
                        {w.status === "paused"
                          ? "Paused"
                          : w.next_at
                            ? shortDate(w.next_at)
                            : d.trigger === "manual"
                              ? "Manual trigger"
                              : d.trigger === "event"
                                ? "App event"
                                : "Not scheduled"}
                      </span>
                    </span>
                    {last && (
                      <span className="wf-card-last">
                        Last run: {statusLabel(last.status)} ·{" "}
                        {when(last.created_at)}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          {workflow && definition && (
            <div className="wf-detail-pane">
              <section
                className="wf-panel wf-definition"
                aria-label="Workflow details"
              >
            <div className="wf-section-head">
              <div className="wf-def-identity">
                <AlexAvatar
                  size={40}
                  name={employeeName(definition.employeeId)}
                  role={employeeFor(definition.employeeId)?.role}
                  status={
                    workflow.status === "active"
                      ? "active"
                      : workflow.status === "paused"
                        ? "paused"
                        : undefined
                  }
                />
                <div>
                  <h2>{workflow.name}</h2>
                  <p className="wf-muted">
                    {statusLabel(workflow.status)} workflow ·{" "}
                    {employeeName(definition.employeeId)}
                  </p>
                </div>
              </div>
              <span className={`wf-badge ${workflow.status}`}>
                {statusLabel(workflow.status)}
              </span>
            </div>
          {owner && (
            <div className="wf-actions">
              <button
                disabled={busy || workflow.status !== "active"}
                title={
                  workflow.status !== "active"
                    ? "Activate this workflow to test it"
                    : "Run using read-only tools"
                }
                onClick={() =>
                  void act({
                    action: "test",
                    id: workflow.id,
                    key: crypto.randomUUID(),
                  })
                }
              >
                <Play size={15} />
                Test
              </button>
              <button
                className="wf-primary"
                aria-label={
                  workflow.status === "draft" ? "Review & activate" : undefined
                }
                disabled={busy}
                onClick={() =>
                  void act({
                    action: workflow.status === "active" ? "pause" : "activate",
                    id: workflow.id,
                  })
                }
              >
                {workflow.status === "active" ? <Pause size={14} /> : null}
                {workflow.status === "active"
                  ? "Pause"
                  : workflow.status === "draft"
                    ? "Activate"
                    : "Resume"}
              </button>
              {workflow.status === "active" && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void act({
                      action: "run",
                      id: workflow.id,
                      key: crypto.randomUUID(),
                    })
                  }
                >
                  <Play size={14} />
                  Run
                </button>
              )}
              <button
                disabled={busy || workflow.status === "active"}
                title={
                  workflow.status === "active"
                    ? "Pause before editing"
                    : undefined
                }
                onClick={editWorkflow}
              >
                Edit
              </button>
            </div>
          )}
          <h3 className="sr-only">Steps & permissions</h3>
          <WorkflowTimeline agents={agents} definition={definition} />
          {owner && (
            <button
              className="wf-wide wf-add-step"
              disabled={
                busy ||
                workflow.status === "active" ||
                definition.steps.length >= 20
              }
              title={
                workflow.status === "active"
                  ? "Pause before adding steps"
                  : undefined
              }
              onClick={() => {
                editWorkflow();
                setDraft({
                  ...definition,
                  steps: [
                    ...definition.steps,
                    {
                      ...newStep(definition.employeeId),
                      toolkit: apps[0] || "github",
                    },
                  ],
                });
              }}
            >
              <Plus size={16} />
              Add step
            </button>
          )}
          <details className="wf-settings">
            <summary>Settings & permissions</summary>
            <p>{definition.purpose}</p>
            <span className="wf-badge">
              {definition.approvalMode === "automatic"
                ? "Automatic Execution"
                : "Manual Approval"}
            </span>
            <p>
              Supervisor: {employeeName(definition.employeeId)} · Owner: you ·
              Version {workflow.version}
            </p>
            <p>
              {scheduleDescription(definition)}
              {workflow.next_at ? ` · Next run: ${when(workflow.next_at)}` : ""}
            </p>
            <p>
              Read retries: {definition.retries}. Each step checks its
              employee’s current app permissions. Sensitive actions need your
              approval.
            </p>
            <Link href="/dashboard/integrations">
              Manage integration permissions →
            </Link>
            {definition.trigger === "event" && owner && (
              <details>
                <summary>Connect an app event</summary>
                <p>
                  Register a supported Composio trigger after configuring the
                  project webhook. One source per workflow.
                </p>
                <label>
                  Connected account
                  <select
                    value={triggerAccount}
                    onChange={(e) => setTriggerAccount(e.target.value)}
                  >
                    <option value="">Choose account</option>
                    {accounts.map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.slug} · {a.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Composio trigger slug
                  <input
                    value={triggerSlug}
                    onChange={(e) => setTriggerSlug(e.target.value)}
                  />
                </label>
                <label>
                  Trigger configuration (JSON)
                  <textarea
                    value={triggerConfig}
                    onChange={(e) => setTriggerConfig(e.target.value)}
                  />
                </label>
                <button
                  disabled={
                    busy ||
                    workflow.status === "active" ||
                    !triggerAccount ||
                    !triggerSlug
                  }
                  onClick={() => {
                    try {
                      void act({
                        action: "registerTrigger",
                        id: workflow.id,
                        accountId: triggerAccount,
                        slug: triggerSlug,
                        config: JSON.parse(triggerConfig),
                      });
                    } catch {
                      setError("Invalid trigger JSON.");
                    }
                  }}
                >
                  Register trigger
                </button>
              </details>
            )}
          </details>
        </section>
        <section
          className="wf-panel wf-activity"
          aria-label="Workflow activity"
        >
          <div className="wf-section-head">
            <div>
              <h2>Workflow Activity</h2>
              <p className="wf-muted">
                {currentRun
                  ? `Run · ${workflow.name}`
                  : "No runs yet · " + workflow.name}
              </p>
            </div>
            {currentRun && (
              <span className={`wf-badge ${currentRun.status}`}>
                {statusLabel(currentRun.status)}
              </span>
            )}
          </div>
          {runs.length > 1 && (
            <label className="wf-run-select">
              Execution
              <select
                value={currentRun?.id || ""}
                onChange={(e) => {
                  setSelectedRunId(e.target.value);
                  setReviewId(undefined);
                }}
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {when(r.created_at)} · {statusLabel(r.status)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!currentRun ? (
            <div className="wf-empty wf-activity-empty">
              <Clock3 size={24} />
              <p>
                Activate and run this workflow to see what your team
                accomplishes.
              </p>
            </div>
          ) : (
            <>
            <div className="wf-activity-list">
                {currentSteps.map((s) => {
                  const action = s.action ? JSON.parse(s.action) : null;
                  const output = s.output ? JSON.parse(s.output) : null;
                  const step =
                    workflow.version === currentRun.version
                      ? data.agentSteps?.find(
                          (p) =>
                            p.run_id === currentRun?.id &&
                            p.position === s.position,
                        )
                        ? JSON.parse(
                            data.agentSteps.find(
                              (p) =>
                                p.run_id === currentRun?.id &&
                                p.position === s.position,
                            )!.step,
                          )
                        : definition.steps[s.position]
                      : undefined;
                  const approval = currentApprovals.find(
                    (a) =>
                      a.position === s.position &&
                      a.status === "pending" &&
                      a.expires_at > Date.now(),
                  );
                  const status =
                    s.status === "completed"
                      ? "completed"
                      : s.status === "skipped"
                        ? "skipped"
                        : approval
                          ? "waiting_approval"
                          : currentRun.status === "failed"
                            ? "failed"
                            : currentRun.status === "cancelled"
                              ? "cancelled"
                              : s.status;
                  return (
                    <div className="wf-activity-item" key={s.position}>
                      <span className={`wf-activity-icon ${status}`}>
                        {status === "completed" ? (
                          <CheckCircle2 size={17} />
                        ) : approval ? (
                          <ShieldCheck size={18} />
                        ) : status === "failed" ? (
                          <CircleAlert size={17} />
                        ) : status === "dispatched" || status === "running" ? (
                          <LoaderCircle size={17} className="wf-spin" />
                        ) : (
                          <CircleDashed size={17} />
                        )}
                      </span>
                      <div className="wf-activity-copy">
                        <strong>
                          {step?.name ||
                            action?.tool?.replaceAll("_", " ") ||
                            `Step ${s.position + 1}`}
                        </strong>
                        <p>
                          {appName(action?.toolkit || step?.toolkit || "")} ·{" "}
                          {status === "waiting_approval"
                            ? "Needs your approval"
                            : statusLabel(status)}
                        </p>
                        {output?.presentation && (
                          <details>
                            <summary>View results</summary>
                            <UniversalToolResult
                              receipt={{
                                tool: action?.tool || "WORKFLOW",
                                name:
                                  step?.name || action?.tool || "Workflow step",
                                toolkit: action?.toolkit || "",
                                successful: output.successful === true,
                                at:
                                  output.checkedAt ||
                                  new Date(currentRun.created_at).toISOString(),
                                preview: "Verified workflow tool result",
                                result: output.presentation as NormalizedResult,
                                logId: output.logId,
                              }}
                            />
                          </details>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {!currentSteps.length && (
                <p className="wf-muted">
                  {currentRun.status === "queued"
                    ? "Queued. Your team will start when the worker picks up this run."
                    : `This run is ${statusLabel(currentRun.status).toLowerCase()}.`}
                </p>
              )}
              {currentRun.error && (
                <p className="wf-error">{currentRun.error}</p>
              )}
              {currentApprovals
                .filter(
                  (a) => a.status === "pending" && a.expires_at > Date.now(),
                )
                .map((a) => (
                  <div className="wf-approval-callout" key={a.id}>
                    <h3>
                      <ShieldCheck size={16} />
                      Approval required
                    </h3>
                    <p>
                      {employeeName(
                        definition.steps[a.position]?.employeeId ||
                          definition.employeeId,
                      )}{" "}
                      prepared an action. Review the account and exact details
                      before it runs.
                    </p>
                    <button
                      className="wf-primary wf-wide"
                      onClick={() => reviewApproval(a.id)}
                    >
                      <Eye size={17} />
                      Review action
                    </button>
                  </div>
                ))}
              {currentApprovals.map((a) => (
                <details
                  id={`approval-${a.id}`}
                  tabIndex={-1}
                  key={a.id}
                  className="wf-approval-details"
                  open={reviewId === a.id}
                >
                  <summary>
                    {a.status === "pending"
                      ? "Review exact action"
                      : statusLabel(a.status) + " approval"}{" "}
                    · Step {a.position + 1}
                  </summary>
                  <p className="wf-muted">Expires {when(a.expires_at)}</p>
                  <ApprovalContent
                    action={a.action}
                    workflow={workflow.name}
                    employee={employeeName(
                      data.steps.find(
                        (s) =>
                          s.run_id === a.run_id && s.position === a.position,
                      )?.employee_id || definition.employeeId,
                    )}
                  />
                  {owner &&
                    a.status === "pending" &&
                    a.expires_at > Date.now() && (
                      <div className="wf-actions">
                        <button
                          className="wf-primary"
                          disabled={busy}
                          onClick={() =>
                            void act({
                              action: "decide",
                              id: a.id,
                              approve: true,
                            })
                          }
                        >
                          Approve exact action
                        </button>
                        <button
                          disabled={busy}
                          onClick={() =>
                            void act({
                              action: "decide",
                              id: a.id,
                              approve: false,
                            })
                          }
                        >
                          Reject
                        </button>
                      </div>
                    )}
                </details>
              ))}
              {owner &&
                !["completed", "cancelled", "failed"].includes(
                  currentRun.status,
                ) && (
                  <button
                    className="wf-text-button"
                    disabled={busy}
                    onClick={() =>
                      void act({ action: "cancel", id: currentRun.id })
                    }
                  >
                    Cancel run
                  </button>
                )}
            </>
          )}
          {data.summaries?.find((s) => s.run_id === currentRun?.id)
            ?.summary && (
            <p className="wf-proposal">
              {data.summaries.find((s) => s.run_id === currentRun?.id)!.summary}
            </p>
          )}
          <details className="wf-history">
            <summary>
              Execution history & details
              {runs.length ? ` · ${runs.length} runs` : ""}
            </summary>
            {runs.map((r) => (
              <details key={r.id} className="wf-run">
                <summary>
                  <span className={"wf-badge " + r.status}>
                    {r.status.replaceAll("_", " ")}
                  </span>{" "}
                  {when(r.created_at)} · v{r.version} · Step {r.cursor + 1}
                </summary>
                <small>
                  Run {r.id}
                  <br />
                  Finished: {when(r.finished_at)}
                </small>
                {r.error && <p className="wf-error">{r.error}</p>}
                {owner &&
                  !["completed", "cancelled", "failed"].includes(r.status) && (
                    <button
                      disabled={busy}
                      onClick={() => void act({ action: "cancel", id: r.id })}
                    >
                      Cancel run
                    </button>
                  )}
                {data.steps
                  .filter((s) => s.run_id === r.id)
                  .map((s) => {
                    const output = s.output ? JSON.parse(s.output) : null;
                    const action = s.action ? JSON.parse(s.action) : null;
                    return (
                      <div className="wf-step" key={s.position}>
                        <strong>
                          Step {s.position + 1} · {s.status}
                        </strong>
                        <p>
                          {agents.find((a) => a.id === s.employee_id)?.name} ·{" "}
                          {action?.tool}
                        </p>
                        {output?.presentation && (
                          <UniversalToolResult
                            receipt={{
                              tool: action?.tool || "WORKFLOW",
                              name: action?.tool || "Workflow step",
                              toolkit: action?.toolkit || "",
                              successful: output.successful === true,
                              at:
                                output.checkedAt ||
                                new Date(r.created_at).toISOString(),
                              preview: "Verified workflow tool result",
                              result: output.presentation as NormalizedResult,
                              logId: output.logId,
                            }}
                          />
                        )}
                        <details>
                          <summary>Execution details</summary>
                          <pre>
                            {JSON.stringify({ action, output }, null, 2)}
                          </pre>
                        </details>
                      </div>
                    );
                  })}
              </details>
            ))}
          </details>
            </section>
          </div>
          )}
        </div>
      )}
      {!selected && !draft && data.runs.length > 0 && (
        <details className="wf-panel wf-recent">
          <summary>Recent executions</summary>
          <div className="wf-recent-list">
            {data.runs.slice(0, 10).map((run) => (
              <button
                key={run.id}
                onClick={() => {
                  setSelected(run.workflow_id);
                  setSelectedRunId(run.id);
                  setReviewId(undefined);
                }}
              >
                <span>
                  {data.workflows.find((w) => w.id === run.workflow_id)?.name ||
                    "Workflow"}
                  <small>{when(run.created_at)}</small>
                </span>
                <span className={`wf-badge ${run.status}`}>
                  {statusLabel(run.status)}
                </span>
                <ChevronRight size={15} />
              </button>
            ))}
          </div>
        </details>
      )}
      {!!data.notifications.length && (
        <details className="wf-panel wf-notifications">
          <summary>
            <Bell size={15} /> Notifications{" "}
            <span>
              {data.notifications.filter((n) => !n.read_at).length} unread
            </span>
          </summary>
          <button
            disabled={busy || !owner}
            onClick={() => void act({ action: "readNotifications" })}
          >
            Mark all read
          </button>
          {!data.notifications.length && (
            <p className="wf-muted">Workflow updates will appear here.</p>
          )}
          {data.notifications.slice(0, 30).map((n) => (
            <p key={n.id}>
              <strong>{statusLabel(n.kind)}</strong> · {n.message}{" "}
              <small>{when(n.created_at)}</small>
            </p>
          ))}
        </details>
      )}
    </section>
  );
}
const appName = (slug: string) =>
  ({
    gmail: "Gmail",
    monday: "Monday.com",
    googledrive: "Google Drive",
    github: "GitHub",
    googlecalendar: "Google Calendar",
    youtube: "YouTube",
    googlesheets: "Google Sheets",
    gusto: "Gusto",
    clockify: "Clockify",
    slack: "Slack",
    quickbooks: "QuickBooks",
  })[slug] ||
  slug.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
const statusLabel = (status: string) =>
  ({
    waiting_approval: "Waiting for approval",
    draft: "Draft",
    active: "Active",
    paused: "Paused",
    completed: "Completed",
    queued: "Queued",
    running: "Running",
    failed: "Failed",
    cancelled: "Cancelled",
    prepared: "Prepared",
    dispatched: "In progress",
    skipped: "Skipped",
  })[status] ||
  status.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
const shortDate = (timestamp: number) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(timestamp);
function scheduleDescription(d: Definition) {
  if (d.trigger === "event") return "When the connected app event occurs";
  if (d.trigger !== "scheduled" || !d.schedule)
    return "When you or your AI employee run this workflow";
  const s = d.schedule;
  if (s.kind === "interval") return `Every ${s.minutes} minutes`;
  const time = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 1, s.hour, s.minute)));
  return `${s.kind === "daily" ? "Every day" : s.kind === "weekly" ? `Every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][s.weekday]}` : `On day ${s.day} of every month`} at ${time} ${s.timezone}`;
}
function AppIcon({ toolkit }: { toolkit?: string }) {
  const Icon =
    toolkit && /gmail|email|outlook/.test(toolkit)
      ? Mail
      : toolkit && /gusto|payroll|quickbooks/.test(toolkit)
        ? Wallet
        : toolkit && /youtube|analytics|sheets/.test(toolkit)
          ? ChartNoAxesColumnIncreasing
          : toolkit && /drive|dropbox|folder/.test(toolkit)
            ? FolderOpen
            : GitBranch;
  return <Icon size={18} />;
}
function WorkflowTimeline({
  definition,
  agents = [],
}: {
  definition: Definition;
  agents?: Agent[];
}) {
  const nodes = [
    {
      name: "Trigger",
      description: scheduleDescription(definition),
      kind: "trigger",
      toolkit: "",
    },
    ...definition.steps.flatMap((s) => [
      ...(s.approval
        ? [
            {
              name: "Approval checkpoint",
              description: `Review the exact action before ${s.name.toLowerCase()}.`,
              kind: "approval",
              toolkit: "",
            },
          ]
        : []),
      {
        name: s.name,
        description: s.instruction,
        employee:
          agents.find((a) => a.id === s.employeeId)?.name ||
          "Assigned employee",
        employeeRole: agents.find((a) => a.id === s.employeeId)?.role,
        approval: s.approval || definition.approvalMode === "manual",
        kind: "step",
        toolkit: s.toolkit,
      },
    ]),
  ];
  return (
    <ol className="wf-timeline">
      {nodes.map((node, i) => (
        <li key={i} data-kind={node.kind}>
          <span className="wf-step-number">{i + 1}</span>
          <div className="wf-timeline-card">
            <strong>
              {node.kind === "trigger" ? (
                <Clock3 size={17} />
              ) : node.kind === "approval" ? (
                <ShieldCheck size={17} />
              ) : (
                <AppIcon toolkit={node.toolkit} />
              )}{" "}
              {node.name}
            </strong>
            <p>{node.description}</p>
            {"employee" in node && (
              <small className="wf-timeline-meta">
                <AlexAvatar
                  size={16}
                  name={node.employee}
                  role={node.employeeRole}
                />
                <span>
                  {node.employee} · {appName(node.toolkit)} ·{" "}
                  {node.approval
                    ? "Approval required for changes"
                    : "Workflow authorization applies"}
                </span>
              </small>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
function JsonEditor({
  label,
  value,
  onChange,
  onValidityChange,
}: {
  label: string;
  value: unknown;
  onChange: (v: unknown) => void;
  onValidityChange: (invalid: boolean) => void;
}) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [error, setError] = useState("");

  return (
    <label>
      {label}
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setError("");
            onValidityChange(false);
          } catch {
            setError("Enter valid JSON before saving.");
            onValidityChange(true);
          }
        }}
      />
      {error && <small role="alert">{error}</small>}
    </label>
  );
}

function ApprovalContent({
  action,
  workflow,
  employee,
}: {
  action: string;
  workflow: string;
  employee: string;
}) {
  const a = JSON.parse(action || "{}");
  return (
    <div>
      <p>
        {workflow} · {employee}
      </p>
      <p>
        Application: {appName(a.toolkit || "unknown")} · Account: {a.accountId}
      </p>
      <p>Action: {String(a.tool || "").replaceAll("_", " ")}</p>
      <p>
        This action changes external data. Approval authorizes only the exact
        content and destination shown below.
      </p>
      {Object.entries(a.args || {}).map(([key, value]) => (
        <div key={key}>
          <strong>{key.replaceAll("_", " ")}</strong>
          <p className="wf-exact-content">
            {typeof value === "string" ? value : JSON.stringify(value, null, 2)}
          </p>
        </div>
      ))}
      {Array.isArray(a.sources) &&
        a.sources.map(
          (
            source: {
              resourceId: string;
              position?: number;
              data: Record<string, unknown>;
            },
            index: number,
          ) => (
            <div key={index}>
              <strong>Source message {source.resourceId}</strong>
              {source.position !== undefined && (
                <p>Retrieved in step {source.position + 1}</p>
              )}
              {Object.entries(source.data).map(([key, value]) => (
                <div key={key}>
                  <strong>{key}</strong>
                  <p className="wf-exact-content">
                    {typeof value === "string" ? value : JSON.stringify(value)}
                  </p>
                </div>
              ))}
            </div>
          ),
        )}
      <details>
        <summary>Technical details</summary>
        <pre>{JSON.stringify(a, null, 2)}</pre>
      </details>
    </div>
  );
}
