"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronLeft,
  Clock3,
  MessageSquare,
  Plug,
  Plus,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { AgentChat } from "./agent-chat";
import { AlexAvatar } from "./alex-avatar";
import { jobTitle } from "@/lib/job-title";
import type { Agent } from "@/lib/types";
import type { Job, JobEvent } from "@/lib/jobs/schema";

type Catalog = {
  apps: { slug: string; name: string; logo?: string }[];
  accounts: { id: string; slug: string; status: string }[];
  permissions: { accountId: string; agentId: string; mode: string }[];
};

const PROFILE_TABS = [
  "conversation",
  "instructions",
  "assignments",
  "activity",
  "tools",
] as const;

type ProfileTab = (typeof PROFILE_TABS)[number];

function statusTone(
  status: string,
): "positive" | "warning" | "danger" | "neutral" {
  const s = status.toLowerCase();
  if (["active", "completed", "done"].includes(s)) return "positive";
  if (["running", "waiting_approval", "waiting approval", "pending"].includes(s))
    return "warning";
  if (["failed", "error"].includes(s)) return "danger";
  return "neutral";
}

export function EmployeeDirectory({
  agents,
  employeeId,
  owner,
  pending,
  geminiEnabled,
  viewerName,
  onEdit,
  onCreate,
  onRemove,
}: {
  agents: Agent[];
  employeeId?: string;
  owner: boolean;
  pending: boolean;
  geminiEnabled: boolean;
  viewerName?: string;
  onEdit: (a: Agent) => void;
  onCreate: () => void;
  onRemove: (a: Agent) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "paused">("all");
  const [tab, setTab] = useState<ProfileTab>("conversation");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [revision, setRevision] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!employeeId || typeof window === "undefined") return;
    const raw = new URLSearchParams(window.location.search).get("tab");
    if (raw === "chat") {
      setTab("conversation");
    } else if (raw && PROFILE_TABS.includes(raw as ProfileTab)) {
      setTab(raw as ProfileTab);
    } else {
      setTab("conversation");
    }
  }, [employeeId]);

  useEffect(() => {
    const abort = new AbortController();
    setError("");
    setLoading(true);
    Promise.allSettled([
      owner
        ? fetch("/api/jobs", { signal: abort.signal }).then((r) => {
            if (!r.ok) throw new Error("Assignments could not be loaded.");
            return r.json();
          })
        : Promise.resolve({ jobs: [] }),
      fetch("/api/integrations", { signal: abort.signal }).then((r) => {
        if (!r.ok) throw new Error("Connected tools could not be loaded.");
        return r.json();
      }),
    ])
      .then(([work, apps]) => {
        if (abort.signal.aborted) return;
        if (work.status === "fulfilled") {
          setJobs(work.value.jobs || []);
          setEvents(work.value.events || []);
        }
        if (apps.status === "fulfilled") setCatalog(apps.value);
        setError(
          [work, apps]
            .filter((r) => r.status === "rejected")
            .map((r) => (r as PromiseRejectedResult).reason.message)
            .join(" "),
        );
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [owner, revision]);

  const selected = agents.find((a) => a.id === employeeId);

  function tools(a: Agent) {
    return (catalog?.accounts || [])
      .map((account) => {
        const mode =
          catalog?.permissions.find(
            (p) => p.accountId === account.id && p.agentId === a.id,
          )?.mode ??
          catalog?.permissions.find(
            (p) => p.accountId === account.id && p.agentId === "*",
          )?.mode ??
          "ask";
        return {
          account,
          app: catalog?.apps.find((x) => x.slug === account?.slug),
          mode,
        };
      })
      .filter((x) => x.mode !== "block");
  }

  const available = agents.filter(
    (a) =>
      (filter === "all" || a.status === filter) &&
      `${a.name} ${a.role} ${a.instructions}`
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
  );

  if (employeeId && !selected) {
    return (
      <section className="ao-empty ao-directory-empty">
        <h2>Employee not found</h2>
        <p>This employee may have been removed from your workspace.</p>
        <Link className="button" href="/dashboard/agents">
          Back to employees
        </Link>
      </section>
    );
  }

  if (selected) {
    const assignments = jobs.filter((j) => j.employee_id === selected.id);
    const connectedTools = tools(selected);
    const agentState: "active" | "paused" =
      selected.status === "active" ? "active" : "paused";

    return (
      <div className="ao-profile" data-tab={tab}>
        <header className="ao-profile-chrome">
          <div className="ao-profile-identity">
            <Link
              className="ao-back"
              href="/dashboard/agents"
              aria-label="Back to all employees"
            >
              <ChevronLeft size={15} />
              <span>Team</span>
            </Link>
            <AlexAvatar
              name={selected.name}
              role={selected.role}
              size={40}
              status={agentState}
              priority
            />
            <div className="ao-profile-titles">
              <h2>{selected.name}</h2>
              <div className="ao-profile-meta">
                <span>{selected.role}</span>
                <span
                  className={`exec-status-flag is-${
                    selected.status === "active" ? "positive" : "neutral"
                  }`}
                >
                  <i aria-hidden="true" />
                  {selected.status === "active" ? "Active" : "Paused"}
                </span>
              </div>
            </div>
          </div>

          <div
            className="ao-profile-tabs"
            role="group"
            aria-label="Employee view"
          >
            {PROFILE_TABS.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>

          <div className="ao-profile-actions">
            {owner && (
              <button
                type="button"
                className="ao-edit-pill"
                onClick={() => onEdit(selected)}
              >
                <Settings2 size={14} />
                <span>Edit employee</span>
              </button>
            )}
          </div>
        </header>

        {error && (
          <p role="alert" className="ao-error">
            <span>{error}</span>
            <button
              type="button"
              className="button"
              onClick={() => setRevision((v) => v + 1)}
            >
              Retry
            </button>
          </p>
        )}

        <div className="ao-profile-stage">
          {tab === "conversation" ? (
            <AgentChat
              studio
              embedded
              viewerName={viewerName}
              agents={agents}
              agentId={selected.id}
              onAgentChange={(id) =>
                window.location.assign(`/dashboard/agents/${id}`)
              }
              geminiEnabled={geminiEnabled}
            />
          ) : tab === "instructions" ? (
            <div className="ao-profile-scroll">
              <div className="ao-instructions-grid">
                <section className="ao-profile-section">
                  <div className="ao-section-top">
                    <div>
                      <h2>Role brief</h2>
                      <p className="ao-section-sub">
                        How {selected.name} approaches tasks, boundaries, and
                        communication style.
                      </p>
                    </div>
                    {owner && (
                      <button
                        type="button"
                        className="exec-ghost-pill"
                        onClick={() => onEdit(selected)}
                      >
                        Edit brief
                      </button>
                    )}
                  </div>
                  <p className="ao-instructions">
                    {selected.instructions ||
                      "No instructions have been added yet."}
                  </p>
                  {owner && (
                    <div className="ao-section-danger">
                      <button
                        type="button"
                        className="ao-remove-link"
                        disabled={pending}
                        onClick={() => onRemove(selected)}
                      >
                        <Trash2 size={14} />
                        <span>Remove employee</span>
                      </button>
                    </div>
                  )}
                </section>

                <aside className="ao-profile-section ao-guardrails">
                  <h2>Working guardrails</h2>
                  <dl className="ao-guardrails-list">
                    <div>
                      <dt>App calls per job</dt>
                      <dd>{selected.toolLimit}</dd>
                    </div>
                    <div>
                      <dt>Availability</dt>
                      <dd>
                        <span
                          className={`exec-status-flag is-${
                            selected.status === "active"
                              ? "positive"
                              : "neutral"
                          }`}
                        >
                          <i aria-hidden="true" />
                          {selected.status === "active" ? "Active" : "Paused"}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt>Role template</dt>
                      <dd>{selected.role}</dd>
                    </div>
                  </dl>
                </aside>
              </div>
            </div>
          ) : tab === "assignments" ? (
            <div className="ao-profile-scroll">
              <section className="ao-profile-section">
                <div className="ao-section-top">
                  <div>
                    <h2>Assigned work</h2>
                    <p className="ao-section-sub">
                      Workflows and delegated objectives handled by{" "}
                      {selected.name}.
                    </p>
                  </div>
                </div>
                {loading ? (
                  <p role="status" className="ao-muted-state">
                    Loading assignments…
                  </p>
                ) : !assignments.length ? (
                  <p className="ao-muted-state">
                    {owner
                      ? `No assignments yet. Switch to Conversation to delegate work to ${selected.name}.`
                      : "Assignments are available to the workspace owner."}
                  </p>
                ) : (
                  <div className="ao-ledger-list">
                    {assignments.map((j) => (
                      <Link
                        className="ao-assignment"
                        href={`/dashboard/workflows?job=${j.id}`}
                        key={j.id}
                      >
                        <div>
                          <strong>{jobTitle(j.objective)}</strong>
                          <small>
                            {new Date(j.updated_at).toLocaleString()}
                          </small>
                        </div>
                        <span
                          className={`exec-status-flag is-${statusTone(j.status)}`}
                        >
                          <i aria-hidden="true" />
                          {j.status.replaceAll("_", " ")}
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            </div>
          ) : tab === "activity" ? (
            <div className="ao-profile-scroll">
              <section className="ao-profile-section">
                <div className="ao-section-top">
                  <div>
                    <h2>Recent activity</h2>
                    <p className="ao-section-sub">
                      Live execution milestones and tool logs for{" "}
                      {selected.name}.
                    </p>
                  </div>
                </div>
                {(() => {
                  const list = events
                    .filter((e) => assignments.some((j) => j.id === e.job_id))
                    .sort((a, b) => b.created_at.localeCompare(a.created_at))
                    .slice(0, 20);
                  if (!list.length) {
                    return (
                      <p className="ao-muted-state">
                        {loading
                          ? "Loading activity…"
                          : owner
                            ? "No recorded activity yet."
                            : "Activity is available to the workspace owner."}
                      </p>
                    );
                  }
                  return (
                    <div className="ao-ledger-list">
                      {list.map((e) => (
                        <article className="ao-profile-event" key={e.id}>
                          <span className="ao-event-dot" aria-hidden="true">
                            <Clock3 size={14} />
                          </span>
                          <div className="ao-event-copy">
                            <strong>{e.kind.replaceAll("_", " ")}</strong>
                            <p>{e.message}</p>
                          </div>
                          <time dateTime={e.created_at}>
                            {new Date(e.created_at).toLocaleString()}
                          </time>
                        </article>
                      ))}
                    </div>
                  );
                })()}
              </section>
            </div>
          ) : (
            <div className="ao-profile-scroll">
              <section className="ao-profile-section">
                <div className="ao-section-top">
                  <div>
                    <h2>Tools &amp; permissions</h2>
                    <p className="ao-section-sub">
                      Connected apps {selected.name} can access and their sign-off
                      policy.
                    </p>
                  </div>
                  <Link
                    className="exec-ghost-pill"
                    href="/dashboard/integrations"
                  >
                    Manage app access
                  </Link>
                </div>
                {connectedTools.length > 0 ? (
                  <div className="ao-ledger-list">
                    {connectedTools.map((t, i) => (
                      <div className="ao-assignment" key={i}>
                        <div>
                          <strong>{t.app?.name || t.account?.slug}</strong>
                          <small>{t.account?.status || "Connected"}</small>
                        </div>
                        <span
                          className={`exec-status-flag is-${
                            t.mode === "ask"
                              ? "warning"
                              : t.mode === "read"
                                ? "neutral"
                                : "positive"
                          }`}
                        >
                          <i aria-hidden="true" />
                          {t.mode === "ask"
                            ? "Approval required"
                            : t.mode === "read"
                              ? "Read only"
                              : "Approved actions"}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="ao-muted-state">
                    {loading
                      ? "Loading tools…"
                      : "No app permissions configured for this employee yet."}
                  </p>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="ao-directory">
      <div className="ao-directory-toolbar">
        <label className="ao-search-wrap">
          <Search size={15} aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a teammate by name or role…"
            aria-label="Search employees"
          />
          {query && (
            <button
              type="button"
              className="ao-search-clear"
              aria-label="Clear search"
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </label>

        <div
          className="ao-status-pills"
          role="group"
          aria-label="Employee status"
        >
          {(
            [
              ["all", "Everyone"],
              ["active", "Active"],
              ["paused", "Paused"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={filter === val}
              onClick={() => setFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>

        <span className="ao-count">
          {available.length}{" "}
          {available.length === 1 ? "teammate" : "teammates"}
        </span>
      </div>

      {error && (
        <p role="alert" className="ao-error">
          {error}
        </p>
      )}

      <div
        className={`ao-people ${available.length === 1 ? "is-solo" : ""}`}
      >
        {available.map((a) => {
          const assigned = jobs.filter(
            (j) =>
              j.employee_id === a.id &&
              !["completed", "failed", "cancelled"].includes(j.status),
          );
          const connectedCount = tools(a).length;
          return (
            <article className="ao-person" key={a.id}>
              <header className="ao-person-head">
                <Link
                  href={`/dashboard/agents/${a.id}`}
                  className="ao-person-id-link"
                  aria-label={`View ${a.name}`}
                >
                  <AlexAvatar
                    name={a.name}
                    role={a.role}
                    size={50}
                    status={a.status === "active" ? "active" : "paused"}
                  />
                  <div className="ao-person-title">
                    <h2>{a.name}</h2>
                    <div className="ao-person-sub">
                      <span className="ao-role">{a.role}</span>
                      <span
                        className={`exec-status-flag is-${
                          a.status === "active" ? "positive" : "neutral"
                        }`}
                      >
                        <i aria-hidden="true" />
                        {a.status === "active" ? "Available" : "Paused"}
                      </span>
                    </div>
                  </div>
                </Link>

                {owner && (
                  <button
                    type="button"
                    className="ao-person-edit"
                    title={`Edit ${a.name}`}
                    aria-label={`Edit ${a.name}`}
                    onClick={() => onEdit(a)}
                  >
                    <Settings2 size={15} />
                  </button>
                )}
              </header>

              <p className="ao-brief">
                {a.instructions ||
                  "A clear brief helps this teammate handle tasks and approvals consistently."}
              </p>

              <div className="ao-person-telemetry">
                <div className="ao-telemetry-cell">
                  <span className="ao-telemetry-label">
                    <Clock3 size={12} aria-hidden="true" />
                    Current focus
                  </span>
                  <strong>
                    {loading
                      ? "Loading assignments…"
                      : assigned.length
                        ? jobTitle(assigned[0].objective)
                        : owner
                          ? "Ready for assignments"
                          : "Ready for conversation"}
                  </strong>
                </div>
                <div className="ao-telemetry-cell">
                  <span className="ao-telemetry-label">
                    <Plug size={12} aria-hidden="true" />
                    Tool access
                  </span>
                  <strong>
                    {loading
                      ? "Checking apps…"
                      : catalog
                        ? `${connectedCount} ${connectedCount === 1 ? "app" : "apps"} · ${a.toolLimit} calls/job`
                        : `${a.toolLimit} calls/job`}
                  </strong>
                </div>
              </div>

              <footer className="ao-person-foot">
                <Link
                  className="ao-talk-btn"
                  href={`/dashboard/agents/${a.id}?tab=chat`}
                >
                  <MessageSquare size={14} />
                  <span>Talk to {a.name}</span>
                </Link>
                <Link
                  className="ao-profile-link"
                  href={`/dashboard/agents/${a.id}`}
                  aria-label={`View ${a.name}'s profile`}
                >
                  <span>Profile</span>
                  <ArrowUpRight size={14} />
                </Link>
              </footer>
            </article>
          );
        })}
      </div>

      {!available.length && (
        <div className="ao-empty ao-directory-empty">
          <h2>
            {agents.length ? "No matching teammates" : "Make your first hire"}
          </h2>
          <p>
            {agents.length
              ? "Try another name, role, or status filter."
              : "Give your employee a name, a role, and a clear brief."}
          </p>
          {owner && !agents.length && (
            <button type="button" className="button primary" onClick={onCreate}>
              <Plus size={16} /> Add employee
            </button>
          )}
        </div>
      )}
    </section>
  );
}
