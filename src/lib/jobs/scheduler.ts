import type { SupabaseClient } from "@supabase/supabase-js";
import { nextSchedule, scheduleSchema } from "../workflows/schema";
import { stateError } from "./store";
import { gmailEvent } from "./gmail-source";
import type { Job } from "./schema";
export async function scheduleJobs(client: SupabaseClient) {
  const { data, error } = await client
    .from("ai_jobs")
    .select("id,next_at,schedule")
    .not("next_at", "is", null)
    .lte("next_at", new Date().toISOString())
    .not("status", "in", "(paused,cancelled)")
    .limit(20);
  if (error) throw stateError(error);
  for (const root of data || []) {
    const next = new Date(
      nextSchedule(scheduleSchema.parse(root.schedule), Date.now()),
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
