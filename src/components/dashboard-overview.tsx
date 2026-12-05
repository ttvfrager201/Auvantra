"use client";
import { useWorkspaceUsage } from "./workspace-usage";
import { usageBlocksTask } from "@/lib/usage-visibility";
import { jobTitle } from "@/lib/job-title";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  MessageSquare,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Plug,
  Plus,
} from "lucide-react";
import type { Agent } from "@/lib/types";
import type { Job } from "@/lib/jobs/schema";

type App = { slug: string; name: string; logo?: string };
type Props = {
  name: string;
  agents: Agent[];
  owner: boolean;
  onChat: (draft: string) => void;
  onCreate: () => void;
};
export function DashboardOverview({
  name,
  agents,
  owner,
  onChat,
  onCreate,
}: Props) {
  const usage = useWorkspaceUsage();
  const [draft, setDraft] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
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
  const attention = jobs.filter((j) =>
    ["waiting_approval", "blocked", "failed", "uncertain"].includes(j.status),
  );
  const completed = jobs.filter((j) => j.status === "completed");
  const alex =
    agents.find((a) => a.name.toLowerCase() === "alex") ||
    agents.find((a) => a.role === "Supervisor");
  function workRows(items: Job[], empty: string) {
    return loading ? (
      <p className="au-empty" role="status">
        Checking your team's work...
      </p>
    ) : items.length ? (
      <div className="au-work-rows">
        {items.slice(0, 5).map((j) => (
          <Link href={`/dashboard/workflows?job=${j.id}`} key={j.id}>
            <span className="au-work-icon">
              {j.status === "completed" ? (
                <CheckCircle2 size={18} />
              ) : (
                <Clock3 size={18} />
              )}
            </span>
            <div>
              <strong>{jobTitle(j.objective)}</strong>
              <small>
                {agents.find((a) => a.id === j.employee_id)?.name ||
                  "Your employee"}{" "}
                / {j.status.replaceAll("_", " ")}
              </small>
            </div>
            <ArrowRight size={16} />
          </Link>
        ))}
      </div>
    ) : (
      <p className="au-empty">{empty}</p>
    );
  }
  return (
    <div className="au-home">
      <header className="au-welcome">
        <div>
          <h1>Room for your next big idea.</h1>
          <p>
            Welcome back, {name.split(" ")[0]}. Let&apos;s put your team to
            work.
          </p>
        </div>
        <Link className="button" href="/dashboard/workflows">
          View all work <ArrowRight size={15} />
        </Link>
      </header>
      {error && (
        <p className="au-error" role="alert">
          {error}
        </p>
      )}
      <div className="au-home-grid">
        <section className="au-command">
          <header>
            <span className="au-identity">
              {alex?.name.slice(0, 1) || "A"}
              {alex?.status === "active" && <i />}
            </span>
            <div>
              <h2>
                {alex
                  ? `A little direction. ${alex.name} takes it from here.`
                  : "Your next task starts here."}
              </h2>
              <p>
                {alex
                  ? `${alex.name}, your ${alex.role.toLowerCase()}`
                  : "Create an employee to start assigning work."}
              </p>
            </div>
          </header>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && !usageBlocksTask(usage.data, "chat"))
                onChat(draft.trim());
            }}
          >
            <label className="sr-only" htmlFor="workspace-goal">
              What would you like to get done?
            </label>
            <textarea
              id="workspace-goal"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="What would you like to get done?"
              rows={3}
            />
            <footer>
              <Link href="/dashboard/integrations">
                <Plug size={15} />
                Connected tools
              </Link>
              <button
                className="button primary"
                disabled={
                  !draft.trim() ||
                  !agents.length ||
                  usageBlocksTask(usage.data, "chat")
                }
                type="submit"
              >
                Let&apos;s work <ArrowRight size={16} />
              </button>
            </footer>
          </form>
          {usageBlocksTask(usage.data, "chat") && <p className="au-form-note" role="status">Your plan allowance needs attention. {owner ? <Link href="/dashboard/billing">Review billing and usage</Link> : "Ask your workspace owner to review usage."}</p>}
          <div className="au-prompts">
            {[
              "Help me plan a project",
              "Explore my connected apps",
              "Help me prepare a report",
            ].map((prompt) => (
              <button key={prompt} onClick={() => setDraft(prompt)}>
                {prompt}
                <Plus size={14} />
              </button>
            ))}
          </div>
        </section>
        <section className="au-team">
          <header>
            <h2>Your workforce</h2>
            <Link href="/dashboard/agents" aria-label="View employees">
              <ArrowUpRightIcon />
            </Link>
          </header>
          {agents.length ? (
            agents.slice(0, 3).map((a) => (
              <Link
                className="au-teammate"
                href={`/dashboard/agents/${a.id}`}
                key={a.id}
              >
                <span className="au-person">{a.name.slice(0, 1)}</span>
                <div>
                  <strong>{a.name}</strong>
                  <small>{a.role}</small>
                </div>
                <span className="au-availability">
                  {a.status === "active" ? "Available" : "Paused"}
                </span>
              </Link>
            ))
          ) : (
            <p className="au-empty">
              A name, a role, a clear brief. Build your team one employee at a
              time.
            </p>
          )}
          {owner && (
            <button className="au-add" onClick={onCreate}>
              <Plus size={16} />
              Add an employee
            </button>
          )}
          <div className="au-app-summary">
            <Plug size={18} />
            <div>
              <strong>
                {loading
                  ? "Checking connections..."
                  : `${apps.length} connected ${apps.length === 1 ? "app" : "apps"}`}
              </strong>
              <p>Your team&apos;s tools, in one place.</p>
            </div>
            <Link
              href="/dashboard/integrations"
              aria-label="Manage connected apps"
            >
              <ArrowRight size={16} />
            </Link>
          </div>
        </section>
        {!!attention.length && (
          <section className="au-review">
            <header>
              <h2>Ready for your attention</h2>
              <span>{attention.length}</span>
            </header>
            {workRows(attention, "")}
          </section>
        )}
        <section className="au-work">
          <header>
            <h2>Work in motion</h2>
            <span>{!loading && active.length ? active.length : ""}</span>
          </header>
          {workRows(
            active,
            "Nothing in the queue. Give your team a goal above to get things moving.",
          )}
          {worker === false && (
            <p className="au-empty">
              The background worker is unavailable. Queued work is saved.
            </p>
          )}
        </section>
        <section className="au-work">
          <header>
            <h2>Recently finished</h2>
            <Link href="/dashboard/workflows">
              View results <ArrowRight size={14} />
            </Link>
          </header>
          {workRows(
            completed,
            "Completed work will appear here, ready to open and use.",
          )}
        </section>
      </div>
      <footer className="au-home-footer">
        <Link href="/dashboard/chat">
          <MessageSquare size={16} />
          Open a conversation
        </Link>
        {owner && (
          <Link href="/dashboard/billing">
            Billing & usage <ArrowRight size={14} />
          </Link>
        )}
      </footer>
    </div>
  );
}
function ArrowUpRightIcon() {
  return <ArrowRight size={17} />;
}
