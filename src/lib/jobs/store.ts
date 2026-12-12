import { requireSafeIntent } from "../intent-gate";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../security";
import type { Viewer } from "../types";
import type { Definition } from "../workflows/schema";
import { canonical } from "../workflows/store";
import type { Job, JobRepository, JobStep, JobEvent } from "./schema";
export function stateError(error: { message: string; code?: string }) {
  if (["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code || ""))
    return new AppError(
      "The autonomous job database migration has not been applied. Apply 202610300001_autonomous_jobs.sql and restart the worker.",
      503,
    );
  const known =
    /budget reached|already dispatched|lease is no longer|Approval is|action changed|cannot be paused|Only paused|Only blocked|still unresolved|access denied|Fresh approval|unresolved|Job approval|Job-scoped|Approved operation|Approval permits|Duplicate approved|Invalid job approval|Current action|Job account/;
  return new AppError(
    known.test(error.message)
      ? error.message
      : "Job storage is unavailable. Your saved state is retained; retry when the database recovers.",
    known.test(error.message) ? 409 : 503,
  );
}
export class JobStore implements JobRepository {
  constructor(public client: SupabaseClient) {}
  async supportsNativeBatch() {
    const { data, error } = await this.client.rpc("ai_job_batch_ready");
    return !error && data === true;
  }
  async claim(): Promise<Job | null> {
    const { data, error } = await this.client.rpc("ai_job_claim");
    if (error) throw stateError(error);
    return data as Job | null;
  }
  async mutate(
    job: Job,
    operation: string,
    payload: Record<string, unknown> = {},
  ): Promise<Job> {
    const { data, error } = await this.client.rpc("ai_job_mutate", {
      p_id: job.id,
      p_token: job.lease_token,
      p_operation: operation,
      p_payload: payload,
    });
    if (error) throw stateError(error);
    return data as Job;
  }
  async approvalScope(job: Job) {
    const { data, error } = await this.client.rpc("ai_job_approval_scope", {
      p_id: job.id,
      p_actor: job.user_id,
      p_org: job.organization_id,
    });
    if (error && ["PGRST202", "42883"].includes(error.code || "")) return null;
    if (error) throw stateError(error);
    return data as import("./scoped-approval").JobApprovalScope | null;
  }
  async scopeAllows(job: Job, action: import("../workflows/schema").Action) {
    const { data, error } = await this.client.rpc("ai_job_scope_matches", {
      p_id: job.id,
      p_actor: job.user_id,
      p_org: job.organization_id,
      p_action: action,
    });
    if (error && ["PGRST202", "42883"].includes(error.code || "")) return false;
    if (error) throw stateError(error);
    return data === true;
  }
  async history(job: Job): Promise<JobStep[]> {
    const { data, error } = await this.client
      .from("ai_job_steps")
      .select("position,status,step,action,output,error,dispatch_token")
      .eq("job_id", job.id)
      .eq("organization_id", job.organization_id)
      .eq("user_id", job.user_id)
      .order("position")
      .limit(100);
    if (error) throw stateError(error);
    return data as JobStep[];
  }
  async get(user: Viewer, id: string): Promise<Job> {
    const { data, error } = await this.client
      .from("ai_jobs")
      .select("*")
      .eq("id", id)
      .eq("organization_id", user.orgId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) throw stateError(error);
    if (!data) throw new AppError("Job not found.", 404);
    return data as Job;
  }
  async create(
    user: Viewer,
    input: { objective: string; employeeId: string; mode: string; key: string },
    definition: Definition,
    extra: Record<string, unknown> = {},
  ): Promise<Job> {
    await requireSafeIntent(input.objective);
    const row = {
      organization_id: user.orgId,
      user_id: user.id,
      employee_id: input.employeeId,
      objective: input.objective,
      mode: input.mode,
      definition,
      request_key: input.key,
      ...extra,
    };
    const { error } = await this.client.from("ai_jobs").upsert(row, {
      onConflict: "organization_id,user_id,request_key",
      ignoreDuplicates: true,
    });
    if (error) throw stateError(error);
    const { data, error: readError } = await this.client
      .from("ai_jobs")
      .select("*")
      .eq("organization_id", user.orgId)
      .eq("user_id", user.id)
      .eq("request_key", input.key)
      .single();
    if (readError) throw stateError(readError);
    if (
      data.objective !== input.objective ||
      data.employee_id !== input.employeeId ||
      (Object.hasOwn(extra, "schedule") &&
        canonical(data.schedule || null) !==
          canonical(extra.schedule || null)) ||
      (definition.creationFingerprint
        ? data.definition.creationFingerprint !== definition.creationFingerprint
        : canonical(data.definition) !==
          canonical(JSON.parse(JSON.stringify(definition))))
    )
      throw new AppError(
        "This Start request was already used for a different job.",
        409,
      );
    return data as Job;
  }
  async archive(user: Viewer, id: string) {
    const job = await this.get(user, id);
    if (user.role !== "owner") throw new AppError("Job access denied.", 403);
    if (
      !["completed", "cancelled", "blocked"].includes(job.status) ||
      (job.next_at && job.status !== "cancelled")
    )
      throw new AppError("Cancel this job before deleting it.", 409);
    if (
      (await this.history(job)).some(
        (s) => s.status === "dispatched" && s.action?.write,
      )
    )
      throw new AppError("An external write is still unresolved.", 409);
    // Compare-and-set preserves concurrent controls. Keep receipts and deduplication keys.
    const { data, error } = await this.client
      .from("ai_jobs")
      .update({ state: { ...job.state, archivedAt: new Date().toISOString() } })
      .eq("id", id)
      .eq("organization_id", user.orgId)
      .eq("user_id", user.id)
      .eq("status", job.status)
      .eq("state", JSON.stringify(job.state))
      .select("id");
    if (error) throw stateError(error);
    if (!data?.length)
      throw new AppError("The job changed. Refresh before deleting it.", 409);
  }
  async snapshot(user: Viewer) {
    const scoped = (table: string) =>
      this.client
        .from(table)
        .select("*")
        .eq("organization_id", user.orgId)
        .eq("user_id", user.id);
    const results = await Promise.all([
      scoped("ai_jobs")
        .is("state->>archivedAt", null)
        .order("created_at", { ascending: false })
        .limit(100),
      scoped("ai_job_steps")
        .order("updated_at", { ascending: false })
        .limit(300),
      scoped("ai_job_events")
        .order("created_at", { ascending: false })
        .limit(300),
    ]);
    for (const r of results) if (r.error) throw stateError(r.error);
    return {
      jobs: results[0].data as Job[],
      steps: results[1].data as (JobStep & { job_id: string })[],
      events: results[2].data as JobEvent[],
    };
  }
}
