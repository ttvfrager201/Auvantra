"use client";
import { operationLabel } from "@/lib/jobs/approval-rules";
import { useState } from "react";
import type { JobApprovalManifest } from "@/lib/jobs/scoped-approval";
import type { Job } from "@/lib/jobs/schema";
export function JobScopeApproval({
  job,
  disabled,
  onApprove,
}: {
  job: Job;
  disabled: boolean;
  onApprove: (body: unknown) => Promise<unknown>;
}) {
  const [preview, setPreview] = useState<{
    manifest: JobApprovalManifest;
    manifestHash: string;
  }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function inspect() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approval-preview",
          id: job.id,
          expectedHash: job.state.pendingHash,
        }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.error || "Job approval could not be prepared.");
      setPreview(data);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Job approval could not be prepared.",
      );
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="jobs-panel job-scope-review">
      <button
        type="button"
        disabled={disabled || loading}
        onClick={() => void inspect()}
        aria-expanded={!!preview}
      >
        Approve this job
      </button>
      <p>
        Approve remaining matching actions for this job. Review the exact batch
        first.
      </p>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <section aria-label="Remaining matching actions for this job">
          <h4>
            Approve {preview.manifest.operationLimit} exact remaining{" "}
            {preview.manifest.operationLabel}
          </h4>
          <p>
            Application: {preview.manifest.toolkit} · Connected account:{" "}
            {preview.manifest.accountId}
          </p>
          <p>
            Resource:{" "}
            <strong>{JSON.stringify(preview.manifest.resource)}</strong> · Job
            version: {preview.manifest.jobVersion}
          </p>
          <p>
            Expires: {new Date(preview.manifest.expiresAt).toLocaleString()}.
            This authorization ends with this job.
          </p>
          <p>
            Job-only limits: {preview.manifest.limits.externalActions} total
            writes, {preview.manifest.limits.toolCalls} tool calls,{" "}
            {preview.manifest.limits.steps} steps. Global employee settings stay
            unchanged.
          </p>
          <ol>
            {preview.manifest.actions.map((action) => (
              <li key={JSON.stringify(action.args)}>
                <strong>{operationLabel(action)}</strong>
                <pre>{JSON.stringify(action.args, null, 2)}</pre>
              </li>
            ))}
          </ol>
          <p>
            <strong>Excluded:</strong> {preview.manifest.exclusions}
          </p>
          <button
            type="button"
            className="jobs-primary"
            disabled={disabled || loading}
            onClick={() =>
              void onApprove({
                action: "approve-job",
                id: job.id,
                expectedHash: job.state.pendingHash,
                manifestHash: preview.manifestHash,
              })
            }
          >
            Approve remaining {preview.manifest.operationLimit} matching actions
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setPreview(undefined)}
          >
            Back to individual approval
          </button>
        </section>
      )}
    </div>
  );
}
