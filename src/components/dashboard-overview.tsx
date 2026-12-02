"use client";
import { FirstTaskOnboarding } from "./first-task-onboarding";
import { UsageVisibility, useWorkspaceUsage } from "./workspace-usage";
import { usageBlocksTask } from "@/lib/usage-visibility";
import { jobTitle } from "@/lib/job-title";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  MessageSquare,
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock3,
  Layers3,
  LayoutGrid,
  Paperclip,
  Plug,
  Plus,
  Send,
  Sparkles,
  Target,
  Users,
  Zap,
} from "lucide-react";
import type { Agent } from "@/lib/types";
import type { Job, JobEvent } from "@/lib/jobs/schema";

type App = { slug: string; name: string; logo?: string };
type Props = {
  name: string;
  agents: Agent[];
  owner: boolean;
  onChat: (draft: string) => void;
  onCreate: () => void;
  onboardingKey: string;
};
export function DashboardOverview({
  name,
  agents,
  owner,
  onChat,
  onCreate,
  onboardingKey,
}: Props) {
  const usage = useWorkspaceUsage();
  const [draft, setDraft] = useState("");
  const [tab, setTab] = useState("Active");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [apps, setApps] = useState<App[]>([]);
  const [worker, setWorker] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const results = await Promise.allSettled([
        owner
          ? fetch("/api/jobs", {
              signal: controller.signal,
              cache: "no-store",
            }).then(async (r) => {
              if (!r.ok) throw new Error("Jobs could not be loaded.");
              return r.json();
            })
          : Promise.resolve(null),
        fetch("/api/integrations", {
          signal: controller.signal,
        }).then(async (r) => {
          if (!r.ok) throw new Error("Connected apps could not be loaded.");
          return r.json();
        }),
      ]);
      if (controller.signal.aborted) return;
      const [work, integrations] = results;
      if (work.status === "fulfilled" && work.value) {
        setJobs(work.value.jobs || []);
        setEvents(work.value.events || []);
        setWorker(work.value.worker?.available ?? null);
      }
      if (integrations.status === "fulfilled") {
        const data = integrations.value;
        setApps(
          (data.connected || []).map(
            (slug: string) =>
              data.apps?.find((app: App) => app.slug === slug) || {
                slug,
                name: slug,
              },
          ),
        );
      }
      setError(
        results
          .filter((r) => r.status === "rejected")
          .map((r) => (r as PromiseRejectedResult).reason.message)
          .join(" "),
      );
      setLoading(false);
    }
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [owner]);
  const active = jobs.filter(
    (j) => !["completed", "failed", "cancelled"].includes(j.status),
  );
  const failed = jobs.filter((j) =>
    ["failed", "blocked", "uncertain"].includes(j.status),
  );
  const visible =
    tab === "Completed"
      ? jobs.filter((j) => j.status === "completed")
      : tab === "Failed"
        ? failed
        : active;
  return (
    <div className="fd-dashboard">
      <div className="fd-columns">
        <div className="fd-primary">
          <div className="fd-welcome">
            <div>
              <p>{name.split(" ")[0]}’s workspace</p>
              <h1>Good to see you, {name.split(" ")[0]}.</h1>
              <p className="ao-welcome-note">
                Here is where the work stands. Make your next move.
              </p>
            </div>
            <Link className="fd-team-link" href="/dashboard/agents">
              <span className="fd-team-initials" aria-hidden="true">
                <span>A</span>
                {agents.slice(0, 2).map((agent) => (
                  <span key={agent.id}>{agent.name.slice(0, 1)}</span>
                ))}
              </span>
              Meet your team <ArrowRight size={15} />
            </Link>
          </div>
          {owner && (
            <FirstTaskOnboarding
              storageKey={onboardingKey}
              apps={apps}
              jobs={jobs}
              ready={!loading && !error}
              needsSubscription={!!usage.data?.enforced && !usage.data.active}
            />
          )}
          <UsageVisibility state={usage} />
          <section
            className="auvantra-business-summary"
            aria-label="Work at a glance"
            aria-busy={loading}
          >
            {owner && (
              <div>
                <span>In progress</span>
                <strong>{loading || error ? "..." : active.length}</strong>
              </div>
            )}
            {owner && (
              <div>
                <span>Completed</span>
                <strong>
                  {loading || error
                    ? "..."
                    : jobs.filter((job) => job.status === "completed").length}
                </strong>
              </div>
            )}
            <div>
              <span>Connected apps</span>
              <strong>{loading || error ? "..." : apps.length}</strong>
            </div>
            <p>
              {loading
                ? "Checking your workspace..."
                : error
                  ? "Some workspace information is unavailable. Check the work queue for details."
                  : active.length
                    ? "Your team has work in motion. Review the queue for the latest status."
                    : "A clear place to begin. Give Alex a task when you are ready."}
            </p>
          </section>
          <section className="ao-attention" aria-label="Needs your attention">
            <header>
              <h2>Your attention, please</h2>
              <span>
                {loading
                  ? "Loading..."
                  : `${jobs.filter((j) => ["waiting_approval", "blocked", "failed", "uncertain"].includes(j.status)).length} items`}
              </span>
            </header>
            {jobs
              .filter((j) =>
                ["waiting_approval", "blocked", "failed", "uncertain"].includes(
                  j.status,
                ),
              )
              .slice(0, 3)
              .map((j) => (
                <Link key={j.id} href={`/dashboard/workflows?job=${j.id}`}>
                  <span className="ao-attention-icon">
                    <Clock3 size={18} />
                  </span>
                  <div>
                    <strong>{jobTitle(j.objective)}</strong>
                    <small>
                      {j.status === "waiting_approval"
                        ? "Your approval is needed before this work continues."
                        : j.error || "This job needs a closer look."}
                    </small>
                  </div>
                  <span>Review</span>
                </Link>
              ))}
            {!loading &&
              !error &&
              !jobs.some((j) =>
                ["waiting_approval", "blocked", "failed", "uncertain"].includes(
                  j.status,
                ),
              ) && (
                <p>
                  No decisions waiting on you. Your next task can start with
                  Alex.
                </p>
              )}
          </section>
          <form
            className="fd-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && !usageBlocksTask(usage.data, "chat"))
                onChat(draft.trim());
            }}
          >
            <header className="fd-desk-heading">
              <span className="fd-alex-monogram" aria-hidden="true">
                a.
              </span>
              <div>
                <strong>Leave it with Alex</strong>
                <p>Describe the outcome. Start here.</p>
              </div>
            </header>
            <div>
              <input
                aria-label="Give Alex a task"
                placeholder="What would you like to get done?"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </div>
            <footer>
              <Link href="/dashboard/chat" aria-label="Attach a file in chat">
                <Paperclip size={23} />
              </Link>
              <Link href="/dashboard/integrations" aria-label="Browse apps">
                <LayoutGrid size={22} />
              </Link>
              <button
                type="submit"
                aria-label="Send task to Alex"
                disabled={!draft.trim() || usageBlocksTask(usage.data, "chat")}
              >
                <span>Talk to Alex</span>
                <ArrowRight size={18} />
              </button>
            </footer>
          </form>
          <div className="fd-actions">
            <button onClick={() => onChat("")}>
              <Zap />
              <span>
                <strong>New task</strong>
                <small>Assign a one-time task</small>
              </span>
            </button>
            <Link href="/dashboard/workflows">
              <Layers3 />
              <span>
                <strong>Workflows</strong>
                <small>Manage your work</small>
              </span>
            </Link>
            <Link href="/dashboard/integrations">
              <Plug />
              <span>
                <strong>Connect an app</strong>
                <small>Add an integration</small>
              </span>
            </Link>
            {owner ? (
              <button onClick={onCreate}>
                <Users />
                <span>
                  <strong>Add a teammate</strong>
                  <small>Create a new role</small>
                </span>
              </button>
            ) : (
              <Link href="/dashboard/agents">
                <Users />
                <span>
                  <strong>AI Employees</strong>
                  <small>Meet your team</small>
                </span>
              </Link>
            )}
          </div>
          <section className="fd-panel fd-jobs">
            <header>
              <h2>Work queue</h2>
              <div className="fd-tabs">
                {["Active", "Completed", "Failed"].map((t) => (
                  <button
                    key={t}
                    className={tab === t ? "selected" : ""}
                    aria-pressed={tab === t}
                    onClick={() => setTab(t)}
                  >
                    {t}
                    {t === "Active" ? ` (${active.length})` : ""}
                  </button>
                ))}
              </div>
              <Link href="/dashboard/workflows">
                All jobs <ArrowRight size={15} />
              </Link>
            </header>
            {error && (
              <p className="fd-error" role="alert">
                {error}
              </p>
            )}
            <div className="fd-table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Job</th>
                    <th>Employees</th>
                    <th>Status</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.slice(0, 5).map((job) => (
                    <tr key={job.id}>
                      <td>
                        <Link href={`/dashboard/workflows?job=${job.id}`}>
                          <Zap size={23} />
                          {jobTitle(job.objective)}
                        </Link>
                      </td>
                      <td>
                        <span className="fd-employee">
                          <span className="ao-mini-persona">
                            {(
                              agents.find((a) => a.id === job.employee_id)
                                ?.name || "A"
                            ).slice(0, 1)}
                          </span>
                          {agents.find((a) => a.id === job.employee_id)?.name ||
                            "Employee"}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`fd-status ${job.status === "completed" ? "green" : ""}`}
                        >
                          {job.status === "completed" ? (
                            <CheckCircle2 size={16} />
                          ) : (
                            <Activity size={16} />
                          )}{" "}
                          {job.status.replaceAll("_", " ")}
                        </span>
                      </td>
                      <td>
                        {new Date(job.created_at).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && (
              <div className="fd-empty">
                <MessageSquare size={26} />
                <strong>
                  {loading
                    ? "Loading your workspace…"
                    : owner
                      ? `No ${tab.toLowerCase()} jobs yet`
                      : "Your workspace is ready"}
                </strong>
                <p>
                  {owner
                    ? "Give Alex a task to get started."
                    : "Chat with Alex to get started."}
                </p>
                <button onClick={() => onChat("")}>
                  Chat with Alex <ArrowRight size={15} />
                </button>
              </div>
            )}
          </section>
        </div>
        <aside className="fd-secondary">
          <section className="ao-team-roster">
            <header>
              <h2>Your people</h2>
              <Link href="/dashboard/agents">Everyone</Link>
            </header>
            {agents.slice(0, 5).map((a) => (
              <Link href={`/dashboard/agents/${a.id}`} key={a.id}>
                <span className="ao-mini-persona">
                  {a.name.slice(0, 2).toUpperCase()}
                </span>
                <div>
                  <strong>{a.name}</strong>
                  <small>{a.role}</small>
                </div>
                <span
                  className="ao-person-status"
                  data-active={a.status === "active"}
                >
                  {a.status}
                </span>
              </Link>
            ))}
            {!agents.length && (
              <p>Add an employee to start building your team.</p>
            )}
          </section>
          <section className="ao-scheduled">
            <header>
              <h2>Coming up</h2>
              <Clock3 size={17} />
            </header>
            {jobs
              .filter((j) => j.next_at)
              .sort((a, b) => (a.next_at || "").localeCompare(b.next_at || ""))
              .slice(0, 3)
              .map((j) => (
                <Link href={`/dashboard/workflows?job=${j.id}`} key={j.id}>
                  <strong>{jobTitle(j.objective)}</strong>
                  <small>{new Date(j.next_at!).toLocaleString()}</small>
                </Link>
              ))}
            {!jobs.some((j) => j.next_at) && (
              <p>
                {loading
                  ? "Loading scheduled work..."
                  : "No scheduled work. Set a schedule when you create your next job."}
              </p>
            )}
          </section>
          <section className="fd-panel fd-system">
            <span
              className={`fd-system-dot ${worker === true ? "online" : ""}`}
            />
            <div>
              <h2>
                {worker === true
                  ? "Ready for the next task"
                  : worker === false
                    ? "Background work is paused"
                    : "Workspace"}
              </h2>
              <p>
                {worker === true
                  ? "Background tasks are available"
                  : worker === false
                    ? "Chat is available. Jobs need attention."
                    : "Your AI workspace"}
              </p>
            </div>
            <Activity size={32} />
          </section>
          <section className="fd-panel fd-apps">
            <header>
              <h2>
                Your toolkit <span>({apps.length})</span>
              </h2>
              <Link href="/dashboard/integrations">
                Manage <ArrowRight size={15} />
              </Link>
            </header>
            <div className="fd-app-grid">
              {apps.map((app) => (
                <Link
                  href="/dashboard/integrations"
                  key={app.slug}
                  title={app.name}
                >
                  {app.logo ? (
                    <img src={app.logo} alt={app.name} />
                  ) : (
                    <Plug size={30} />
                  )}
                </Link>
              ))}
              <Link href="/dashboard/integrations" className="fd-add-app">
                <Plus size={25} />
                <small>Add App</small>
              </Link>
            </div>
            {!apps.length && (
              <p className="fd-app-empty">
                Connect your apps to put Alex to work.
              </p>
            )}
          </section>
          <section className="fd-panel fd-activity">
            <header>
              <h2>Latest updates</h2>
              <Link href="/dashboard/workflows">
                View All <ArrowRight size={15} />
              </Link>
            </header>
            {[...events]
              .sort((a, b) => b.created_at.localeCompare(a.created_at))
              .slice(0, 3)
              .map((event) => (
                <Link
                  href="/dashboard/workflows"
                  className="fd-event auvantra-event"
                  key={event.id}
                >
                  <span className={/complete/i.test(event.kind) ? "green" : ""}>
                    {/complete/i.test(event.kind) ? (
                      <CheckCircle2 />
                    ) : (
                      <Activity />
                    )}
                  </span>
                  <div>
                    <strong>{event.kind.replaceAll("_", " ")}</strong>
                    <p>{event.message}</p>
                  </div>
                  <time>
                    {new Date(event.created_at).toLocaleTimeString([], {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                </Link>
              ))}
            {!events.length && (
              <p className="fd-activity-empty">
                Your latest job updates will appear here.
              </p>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
