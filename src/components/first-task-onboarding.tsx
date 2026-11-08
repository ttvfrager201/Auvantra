"use client";
import Link from "next/link";
import { CheckCircle2, Circle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { firstTask } from "@/lib/first-task";
import type { Job } from "@/lib/jobs/schema";
export function FirstTaskOnboarding({
  storageKey,
  apps,
  jobs,
  ready,
  needsSubscription = false,
}: {
  storageKey: string;
  apps: { slug: string; name: string }[];
  jobs: Job[];
  ready: boolean;
  needsSubscription?: boolean;
}) {
  const key = `auvantra:first-task:${storageKey}`;
  const [started, setStarted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "{}");
      setStarted(saved.started === true);
      setDismissed(saved.dismissed === true);
    } catch {}
    setRestored(true);
  }, [key]);
  if (!restored || !ready || dismissed || (!started && jobs.length > 0))
    return null;
  const connected = apps.length > 0;
  const jobStarted = jobs.length > 0;
  const completed = jobs.some(
    (job) =>
      job.status === "completed" &&
      (!job.state?.outcome || job.state.outcome === "completed"),
  );
  const steps = [
    {
      label: "Connect one app",
      detail: "Choose an app you already use.",
      done: connected,
    },
    {
      label: "Try a small first job",
      detail: "Start with a summary that makes no changes.",
      done: jobStarted,
    },
    {
      label: "Get your first result",
      detail: "Review what your employee found in Jobs.",
      done: completed,
    },
  ];
  function save(nextStarted: boolean, nextDismissed: boolean) {
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ started: nextStarted, dismissed: nextDismissed }),
      );
    } catch {}
  }
  return (
    <section className="first-task-onboarding" aria-label="First task setup">
      <header>
        <div>
          <h2>
            {completed
              ? "Your first result is ready"
              : "Put your first app to work"}
          </h2>
          <p>
            {completed
              ? "Open Jobs to review your employee’s findings."
              : "Connect an app, try a small job, and see a verified result."}
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss first task setup"
          onClick={() => {
            save(started, true);
            setDismissed(true);
          }}
        >
          <X size={17} />
        </button>
      </header>
      <ol>
        {steps.map((step) => (
          <li key={step.label} data-done={step.done}>
            {step.done ? <CheckCircle2 size={19} /> : <Circle size={19} />}
            <span>
              <strong>{step.label}</strong>
              <small>{step.detail}</small>
            </span>
          </li>
        ))}
      </ol>
      <footer>
        {needsSubscription ? (
          <Link className="button primary" href="/dashboard/billing">
            Choose a plan to start
          </Link>
        ) : !connected ? (
          <Link className="button primary" href="/dashboard/integrations">
            Connect your first app
          </Link>
        ) : !jobStarted ? (
          <button
            className="button primary"
            type="button"
            onClick={() => {
              try {
                sessionStorage.setItem(
                  "auvantra:first-job-draft",
                  firstTask(apps[0]),
                );
              } catch {}
              save(true, false);
              setStarted(true);
              window.location.href = `/dashboard/workflows?firstTask=${encodeURIComponent(apps[0].slug)}`;
            }}
          >
            Try a first job with {apps[0].name}
          </button>
        ) : (
          <Link className="button primary" href="/dashboard/workflows">
            {completed ? "View your result" : "Check your first job"}
          </Link>
        )}
        <span>
          You review the request before starting. Credits apply to execution.
        </span>
      </footer>
    </section>
  );
}
