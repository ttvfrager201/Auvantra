import {
  scheduleOwner,
  occurrenceKey,
  afterOccurrence,
} from "../runtime/ownership";
import { memberDb } from "../runtime/member-db";
import { bindModelScope } from "../model-context";
import { requireSafeIntent } from "../intent-gate";
import { IntentPolicyError } from "../intent-policy";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scheduleSchema } from "../workflows/schema";
import { stateError } from "./store";
import { gmailEvent } from "./gmail-source";
import type { Job } from "./schema";
export async function scheduleJobs(client: SupabaseClient) {
  const { data, error } = await client
    .from("ai_jobs")
    .select("id,next_at,schedule,objective,organization_id,user_id")
    .not("next_at", "is", null)
    .lte("next_at", new Date().toISOString())
    .not("status", "in", "(paused,cancelled)")
    .limit(20);
  if (error) throw stateError(error);
  for (const root of data || []) {
    const db = memberDb(root.user_id),
      source = "import/ai_jobs/" + root.id;
    const [mapped] = await db.query(
      "select id from public.rt_workflows where org_id=$1 and source_key=$2 and lifecycle='active'",
      [root.organization_id, source],
    );
    if (
      (await scheduleOwner(
        db,
        root.organization_id,
        occurrenceKey(
          source,
          "schedule:" + new Date(root.next_at).toISOString(),
        ),
        "legacy",
        !!mapped,
      )) !== "legacy"
    ) {
      const next = new Date(
        afterOccurrence(
          scheduleSchema.parse(root.schedule),
          Date.parse(root.next_at),
          Date.now(),
        ),
      ).toISOString();
      const updated = await client
        .from("ai_jobs")
        .update({ next_at: next })
        .eq("id", root.id)
        .eq("next_at", root.next_at);
      if (updated.error) throw stateError(updated.error);
      continue;
    }
    try {
      bindModelScope(
        {
          orgId: root.organization_id,
          id: root.user_id,
          name: "",
          email: "",
          role: "member",
        },
        root.id,
      );
      await requireSafeIntent(root.objective);
    } catch (error) {
      if (!(error instanceof IntentPolicyError)) throw error;
      const result = await client
        .from("ai_jobs")
        .update({ status: "blocked", next_at: null, error: error.message })
        .eq("id", root.id)
        .eq("organization_id", root.organization_id)
        .eq("user_id", root.user_id);
      if (result.error) throw stateError(result.error);
      continue;
    }
    const next = new Date(
      afterOccurrence(
        scheduleSchema.parse(root.schedule),
        Date.parse(root.next_at),
        Date.now(),
      ),
    ).toISOString();
    const { error } = await client.rpc("ai_job_schedule", {
      p_id: root.id,
      p_due: root.next_at,
      p_next: next,
    });
    if (error) throw stateError(error);
  }
}
export async function jobEvent(
  client: SupabaseClient,
  key: string,
  instance: string,
  account: string,
  providerUser: string,
  input: unknown,
) {
  const match = /^agentos:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(providerUser);
  if (!match) return 0;
  const { data, error } = await client
    .from("ai_jobs")
    .select("*")
    .eq("event_instance", instance)
    .eq("event_account", account)
    .eq("organization_id", match[1])
    .eq("user_id", match[2])
    .eq("status", "watching");
  if (error) throw stateError(error);
  for (const job of (data || []) as Job[]) {
    try {
      bindModelScope(
        {
          orgId: job.organization_id,
          id: job.user_id,
          name: "",
          email: "",
          role: "member",
        },
        job.id,
      );
      await requireSafeIntent(job.objective);
    } catch (error) {
      if (!(error instanceof IntentPolicyError)) throw error;
      const result = await client
        .from("ai_jobs")
        .update({ status: "blocked", next_at: null, error: error.message })
        .eq("id", job.id)
        .eq("organization_id", job.organization_id)
        .eq("user_id", job.user_id);
      if (result.error) throw stateError(result.error);
      continue;
    }
    const { error } = await client.rpc("ai_job_schedule", {
      p_id: job.id,
      p_due: null,
      p_next: null,
      p_event: key,
      p_input: job.definition.accounts.some(
        (a) => a.toolkit === "gmail" && a.accountId === account,
      )
        ? { gmailSource: gmailEvent(input, account, key) }
        : input,
    });
    if (error) throw stateError(error);
  }
  return data?.length || 0;
}
