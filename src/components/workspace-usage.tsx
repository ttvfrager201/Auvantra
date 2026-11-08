"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  allowance,
  usageBlocksTask,
  type WorkspaceUsage,
} from "@/lib/usage-visibility";

export function useWorkspaceUsage() {
  const [data, setData] = useState<WorkspaceUsage | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch("/api/usage", {
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "Could not check your allowance.");
      if (!controller.signal.aborted) {
        setData(result);
        setError("");
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setError(
          error instanceof Error
            ? error.message
            : "Could not check your allowance.",
        );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const visibleRefresh = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(visibleRefresh, 30000);
    window.addEventListener("focus", visibleRefresh);
    document.addEventListener("visibilitychange", visibleRefresh);
    return () => {
      request.current?.abort();
      clearInterval(timer);
      window.removeEventListener("focus", visibleRefresh);
      document.removeEventListener("visibilitychange", visibleRefresh);
    };
  }, [refresh]);
  return { data, error, loading, refresh };
}
export function UsageVisibility({
  state,
  kind = "chat",
}: {
  state: ReturnType<typeof useWorkspaceUsage>;
  kind?: "chat" | "job";
}) {
  const { data, error, loading, refresh } = state;
  const blocked = usageBlocksTask(data, kind);
  return (
    <section
      className="workspace-usage"
      aria-label="Plan allowance"
      data-blocked={blocked}
    >
      <div className="workspace-usage-heading">
        <strong>
          {data?.currentPlan
            ? `${data.currentPlan[0].toUpperCase()}${data.currentPlan.slice(1)} allowance`
            : "Your allowance"}
        </strong>
        {data?.canManageBilling && (
          <Link href="/dashboard/billing">Billing &amp; usage</Link>
        )}
      </div>
      {loading && !data ? <p role="status">Checking your allowance…</p> : null}
      {error && (
        <p role="status">
          {error}
          {data ? " Last known usage is shown." : " Usage is unavailable."}{" "}
          <button type="button" onClick={() => void refresh()}>
            Retry
          </button>
        </p>
      )}
      {data?.limits && (
        <div className="workspace-usage-meters">
          {(
            [
              ["work_credits", "Work credits", data.limits.workCredits],
              ["chat_messages", "Alex messages", data.limits.chatMessages],
              ["workflow_runs", "Workflow runs", data.limits.workflowRuns],
            ] as const
          ).map(([meter, label, limit]) => {
            const value = allowance(data, meter, limit);
            const low = value.remaining / limit <= 0.2;
            return (
              <div key={meter} data-low={low}>
                <span>{label}</span>
                <strong>
                  {value.remaining.toLocaleString()}{" "}
                  <small>/ {limit.toLocaleString()} left</small>
                </strong>
                <progress
                  aria-label={`${label} used or reserved`}
                  value={Math.min(limit, value.used + value.reserved)}
                  max={limit}
                />
                {value.reserved > 0 && (
                  <small>
                    {value.reserved.toLocaleString()} reserved for running work
                  </small>
                )}
              </div>
            );
          })}
        </div>
      )}
      {data && !data.enforced && (
        <p>Development mode: plan limits are not enforced.</p>
      )}
      {data?.enforced && !data.active && (
        <p role="status">
          An active subscription is needed to start work.
          {!data.canManageBilling &&
            " Ask your workspace owner to manage the plan."}
        </p>
      )}
      {blocked && data?.active && (
        <p role="status">
          No allowance remains for a new {kind === "job" ? "job" : "message"}.{" "}
          {data.canManageBilling
            ? "Change plans or wait for the next billing cycle."
            : "Ask your workspace owner to review the plan."}
        </p>
      )}
      {data?.active && (
        <p>
          {kind === "job"
            ? "Starting a job uses one workflow run. "
            : "Each usable reply uses one Alex message. "}
          AI processing and app actions also use credits; the total varies by
          task.{" "}
          {data.periodEnd &&
            `Current allowance ends ${new Date(data.periodEnd).toLocaleDateString()}. `}
          <Link href="/billing-policy">How credits work</Link>
        </p>
      )}
    </section>
  );
}
