"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Search,
  Plus,
  MessageSquare,
  Settings2,
  Plug,
  Clock3,
  ChevronLeft,
  Trash2,
} from "lucide-react";
import { AgentChat } from "./agent-chat";
import { jobTitle } from "@/lib/job-title";
import type { Agent } from "@/lib/types";
import type { Job, JobEvent } from "@/lib/jobs/schema";
type Catalog = {
  apps: { slug: string; name: string; logo?: string }[];
  accounts: { id: string; slug: string; status: string }[];
  permissions: { accountId: string; agentId: string; mode: string }[];
};
export function EmployeeDirectory({
  agents,
  employeeId,
  owner,
  pending,
  geminiEnabled,
  onEdit,
  onCreate,
  onRemove,
}: {
  agents: Agent[];
  employeeId?: string;
  owner: boolean;
  pending: boolean;
  geminiEnabled: boolean;
  onEdit: (a: Agent) => void;
  onCreate: () => void;
  onRemove: (a: Agent) => void;
}) {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("all"),
    [tab, setTab] = useState("conversation");
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [revision, setRevision] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]),
    [catalog, setCatalog] = useState<Catalog | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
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
      `${a.name} ${a.role}`.toLowerCase().includes(query.toLowerCase()),
  );
  if (employeeId && !selected)
    return (
      <section className="ao-empty">
        <h2>Employee not found</h2>
        <p>This employee may have been removed from your workspace.</p>
        <Link className="button" href="/dashboard/agents">
          Back to employees
        </Link>
      </section>
    );
  if (selected) {
    const assignments = jobs.filter((j) => j.employee_id === selected.id);
    return (
      <div className="ao-profile">
        <Link className="ao-back" href="/dashboard/agents">
          <ChevronLeft size={16} /> All employees
        </Link>
        <header className="ao-profile-head">
          <span className="ao-persona" data-tone={selected.role}>
            {selected.name.slice(0, 2).toUpperCase()}
          </span>
          <div>
            <h1>{selected.name}</h1>
            <p>
              {selected.role}{" "}
              <span className="ao-person-status">{selected.status}</span>
            </p>
          </div>
          {owner && (
            <button className="button" onClick={() => onEdit(selected)}>
              <Settings2 size={16} /> Edit employee
            </button>
          )}
        </header>
        <div
          className="ao-profile-tabs"
          role="group"
          aria-label="Employee view"
        >
          {[
            "conversation",
            "instructions",
            "assignments",
            "activity",
            "tools",
          ].map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="ao-error">
            {error}
            <button
              className="button"
              onClick={() => setRevision((v) => v + 1)}
            >
              Retry
            </button>
          </p>
        )}
        {tab === "conversation" ? (
          <AgentChat
            agents={agents}
            agentId={selected.id}
            onAgentChange={(id) =>
              window.location.assign(`/dashboard/agents/${id}`)
            }
            geminiEnabled={geminiEnabled}
          />
        ) : tab === "instructions" ? (
          <section className="ao-profile-section">
            <h2>A clear brief</h2>
            <p className="ao-instructions">
              {selected.instructions || "No instructions have been added."}
            </p>
            <dl>
              <div>
                <dt>App calls per job</dt>
                <dd>{selected.toolLimit}</dd>
              </div>
              <div>
                <dt>Availability</dt>
                <dd>{selected.status}</dd>
              </div>
            </dl>
            {owner && (
              <button
                className="button"
                disabled={pending}
                onClick={() => onRemove(selected)}
              >
                <Trash2 size={16} /> Remove employee
              </button>
            )}
          </section>
        ) : tab === "assignments" ? (
          <section className="ao-profile-section">
            <h2>Assigned work</h2>
            {loading ? (
              <p role="status">Loading assignments…</p>
            ) : !assignments.length ? (
              <p>
                {owner
                  ? "No assignments yet. Start a conversation to give this employee a task."
                  : "Assignments are available to the workspace owner."}
              </p>
            ) : (
              assignments.map((j) => (
                <Link
                  className="ao-assignment"
                  href={`/dashboard/workflows?job=${j.id}`}
                  key={j.id}
                >
                  <div>
                    <strong>{jobTitle(j.objective)}</strong>
                    <small>{new Date(j.updated_at).toLocaleString()}</small>
                  </div>
                  <span>{j.status.replaceAll("_", " ")}</span>
                </Link>
              ))
            )}
          </section>
        ) : tab === "activity" ? (
          <section className="ao-profile-section">
            <h2>Recent activity</h2>
            {events
              .filter((e) => assignments.some((j) => j.id === e.job_id))
              .sort((a, b) => b.created_at.localeCompare(a.created_at))
              .slice(0, 20)
              .map((e) => (
                <article className="ao-profile-event" key={e.id}>
                  <Clock3 size={16} />
                  <div>
                    <strong>{e.kind.replaceAll("_", " ")}</strong>
                    <p>{e.message}</p>
                    <time>{new Date(e.created_at).toLocaleString()}</time>
                  </div>
                </article>
              ))}
            {!events.some((e) =>
              assignments.some((j) => j.id === e.job_id),
            ) && (
              <p>
                {loading
                  ? "Loading activity..."
                  : owner
                    ? "No recorded activity yet."
                    : "Activity is available to the workspace owner."}
              </p>
            )}
          </section>
        ) : (
          <section className="ao-profile-section">
            <h2>Tools & permissions</h2>
            <p>Access granted to {selected.name} in connected apps.</p>
            {tools(selected).map((t, i) => (
              <div className="ao-assignment" key={i}>
                <div>
                  <strong>{t.app?.name || t.account?.slug}</strong>
                  <small>{t.account?.status}</small>
                </div>
                <span>
                  {t.mode === "ask"
                    ? "Approval required"
                    : t.mode === "read"
                      ? "Read only"
                      : "Approved actions"}
                </span>
              </div>
            ))}
            {!tools(selected).length && (
              <p>
                {loading
                  ? "Loading tools…"
                  : "No app permissions configured for this employee."}
              </p>
            )}
            <Link className="button" href="/dashboard/integrations">
              Manage app access
            </Link>
          </section>
        )}
      </div>
    );
  }
  return (
    <section className="ao-directory">
      <div className="ao-directory-toolbar">
        <label>
          <Search size={18} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a teammate"
            aria-label="Search employees"
          />
        </label>
        <select
          aria-label="Employee status"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">Everyone</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
        </select>
        <span>
          {available.length} {available.length === 1 ? "employee" : "employees"}
        </span>
      </div>
      {error && (
        <p role="alert" className="ao-error">
          {error}
        </p>
      )}
      <div className="ao-people">
        {available.map((a) => {
          const assigned = jobs.filter(
            (j) =>
              j.employee_id === a.id &&
              !["completed", "failed", "cancelled"].includes(j.status),
          );
          return (
            <article className="ao-person" key={a.id}>
              <header>
                <Link
                  href={`/dashboard/agents/${a.id}`}
                  className="ao-persona"
                  data-tone={a.role}
                  aria-label={`View ${a.name}`}
                >
                  {a.name.slice(0, 2).toUpperCase()}
                </Link>
                <span
                  className="ao-person-status"
                  data-active={a.status === "active"}
                >
                  {a.status === "active" ? "Available" : "Paused"}
                </span>
                {owner && (
                  <button
                    className="icon-button"
                    title={`Edit ${a.name}`}
                    aria-label={`Edit ${a.name}`}
                    onClick={() => onEdit(a)}
                  >
                    <Settings2 size={17} />
                  </button>
                )}
              </header>
              <h2>
                <Link href={`/dashboard/agents/${a.id}`}>{a.name}</Link>
              </h2>
              <p className="ao-role">{a.role}</p>
              <p className="ao-brief">
                {a.instructions ||
                  "A clear brief helps this employee do their best work."}
              </p>
              <div className="ao-person-work">
                <Clock3 size={15} />
                <span>
                  {loading
                    ? "Loading assignments…"
                    : assigned.length
                      ? jobTitle(assigned[0].objective)
                      : owner
                        ? "No active assignments"
                        : "Ready for a conversation"}
                </span>
              </div>
              <div className="ao-person-tools">
                <Plug size={14} />
                {loading
                  ? "Loading tools…"
                  : catalog
                    ? `${tools(a).length} connected tools`
                    : "Tools unavailable"}
              </div>
              <footer>
                <Link href={`/dashboard/agents/${a.id}`}>
                  <MessageSquare size={16} /> Talk to {a.name}
                </Link>
                <Link
                  href={`/dashboard/agents/${a.id}`}
                  aria-label={`View ${a.name}'s profile`}
                >
                  View profile
                </Link>
              </footer>
            </article>
          );
        })}
      </div>
      {!available.length && (
        <div className="ao-empty">
          <h2>
            {agents.length ? "No matching teammates" : "Make your first hire"}
          </h2>
          <p>
            {agents.length
              ? "Try another name, role, or status."
              : "Give your employee a name, a role, and a clear brief."}
          </p>
          {owner && !agents.length && (
            <button className="button primary" onClick={onCreate}>
              <Plus size={16} /> Add employee
            </button>
          )}
        </div>
      )}
    </section>
  );
}
