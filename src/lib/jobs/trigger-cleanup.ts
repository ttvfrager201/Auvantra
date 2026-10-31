import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "../types";
import { getComposio } from "../composio";
import { AppError } from "../security";
import { JobStore, stateError } from "./store";

/** Retire only a cancelled listener belonging to this verified owner.
 * Retain the reservation if provider deletion is uncertain, and retain all job evidence.
 */
export async function releaseCancelledSource(
  client: SupabaseClient,
  user: Viewer,
  accountId: string,
  slug: string,
  signal = AbortSignal.timeout(15000),
) {
  const { data, error } = await client.from("ai_job_trigger_sources")
    .select("job_id").eq("account_id", accountId).eq("slug", slug).maybeSingle();
  if (error) throw stateError(error);
  if (!data) return;
  const previous = await new JobStore(client).get(user, data.job_id);
  if (previous.status !== "cancelled") return;
  if (previous.event_account && previous.event_account !== accountId)
    throw new AppError("The saved listener account does not match this event source.", 409);
  if (!previous.event_instance && /registration could not be confirmed/i.test(previous.error || ""))
    throw new AppError("The previous listener registration is uncertain. Reconcile it with the provider before replacing it.", 409);
  if (previous.event_instance) {
    try {
      await getComposio().triggers.delete(previous.event_instance, { signal });
    } catch (error) {
      const missing = error as { status?: number; cause?: { status?: number } };
      if (missing.status !== 404 && missing.cause?.status !== 404)
        throw new AppError("The cancelled Gmail listener could not be removed from the provider. Retry Start; its reservation has been kept to prevent duplicate listeners.", 503);
    }
  }
  const removed = await client.from("ai_job_trigger_sources").delete()
    .eq("account_id", accountId).eq("slug", slug).eq("job_id", previous.id);
  if (removed.error) throw stateError(removed.error);
}

export async function releaseCancelledJobSources(client: SupabaseClient, user: Viewer, jobId: string) {
  const { data, error } = await client.from("ai_job_trigger_sources").select("account_id,slug").eq("job_id", jobId);
  if (error) throw stateError(error);
  for (const source of data || []) await releaseCancelledSource(client, user, source.account_id, source.slug);
}
