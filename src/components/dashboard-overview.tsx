"use client";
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
import { AlexAvatar } from "./alex-avatar";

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
  const nextWork = attention[0] || active[0] || completed[0];
  return (
    <div className="reference-home">
      {error && (
        <p className="au-error" role="alert">
          {error}
        </p>
      )}
      <section className="reference-hero">
        <div>
          <p className="reference-greeting">
            Welcome back, {name.split(" ")[0]}
          </p>
          <h1>
            Your AI workforce,
            <br />
            ready to work.
          </h1>
          <p>
            Assign work, track progress, and get results with Alex and your
            team.
          </p>
          <div className="reference-actions">
            <Link className="button primary" href="/dashboard/chat">
              Talk to Alex <ArrowRight size={16} />
            </Link>
            {owner && (
              <Link className="button" href="/dashboard/workflows?new=1">
                <Plus size={16} /> New job
              </Link>
            )}
          </div>
        </div>
        <div className="alex-glass">
          {alex ? (
            <AlexAvatar
              size={64}
              name={alex.name}
              role={alex.role}
              status={alex.status === "paused" ? "paused" : "active"}
              priority
              className="alex-glass-portrait"
            />
          ) : (
            <span className="alex-glass-avatar">A</span>
          )}
          <div>
            <h2>{alex?.name || "Build your team"}</h2>
            <p>{alex?.role || "Your first AI employee"}</p>
          </div>
          <div className="alex-glass-status">
            <span>
              {alex
                ? alex.status === "active"
                  ? "Available"
                  : "Paused"
                : "Ready when you are"}
            </span>
            <span className="alex-wave" aria-hidden="true">
              {[12, 24, 18, 34, 46, 30, 18, 28, 12].map((height, i) => (
                <i key={i} style={{ height }} />
              ))}
            </span>
          </div>
          {alex ? (
            <Link
              href={`/dashboard/agents/${alex.id}`}
              className="alex-glass-link"
              aria-label={`Open ${alex.name}'s profile`}
            >
              <ArrowRight size={17} />
            </Link>
          ) : (
            owner && (
              <button className="button" onClick={onCreate}>
                Add employee
              </button>
            )
          )}
        </div>
      </section>
      <section
        className="reference-summaries"
        aria-label="Workspace work summary"
      >
        {[
          ["Active work", active.length, "In progress", "active"],
          ["Needs attention", attention.length, "Requires review", "review"],
          ["Completed", completed.length, "Finished work", "completed"],
        ].map(([label, count, caption, filter]) => (
          <Link
            className="reference-stat"
            href={`/dashboard/workflows?status=${filter}`}
            key={label}
          >
            <span>
              <span className="reference-stat-icon">
                {filter === "completed" ? (
                  <CheckCircle2 size={18} />
                ) : (
                  <Clock3 size={18} />
                )}
              </span>
              {label}
            </span>
            <strong className={loading ? "is-loading" : undefined}>
              {loading ? "—" : count}
            </strong>
            <small>{caption}</small>
          </Link>
        ))}
        <div className="reference-continue">
          <h2>
            {attention.length
              ? "Ready for review"
              : active.length
                ? "Continue working"
                : "Your next step"}
          </h2>
          {loading ? (
            <p>Checking your team's work...</p>
          ) : nextWork ? (
            <Link href={`/dashboard/workflows?job=${nextWork.id}`}>
              <p>{jobTitle(nextWork.objective)}</p>
              <span>
                {nextWork.status.replaceAll("_", " ")} <ArrowRight size={16} />
              </span>
            </Link>
          ) : (
            <>
              <p>
                Give Alex a goal. Work will appear here as it moves forward.
              </p>
              <Link href="/dashboard/chat">
                Start a conversation <ArrowRight size={16} />
              </Link>
            </>
          )}
        </div>
      </section>
      <div className="reference-home-foot">
        <Link href="/dashboard/agents">
          {agents.length} {agents.length === 1 ? "employee" : "employees"}
        </Link>
        <Link href="/dashboard/integrations">
          <Plug size={15} />
          {loading
            ? "Checking connections..."
            : `${apps.length} connected apps`}
        </Link>
        {worker === false && (
          <span role="status">Background worker unavailable</span>
        )}
      </div>
    </div>
  );
}
