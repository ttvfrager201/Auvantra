import { modelScope } from "./model-context";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import type { ModelUsage } from "./workspace-usage";
import { settleAllowance, tokenCredits } from "./usage-reservations";
import { workCreditPolicy } from "./work-credit-policy";
import { AppError } from "./security";

export function modelCost(model: string, usage: ModelUsage) {
  const count = (n?: number) => (Number.isSafeInteger(n) && n! >= 0 ? n! : 0);
  const input = count(usage.promptTokenCount);
  const output =
    count(usage.candidatesTokenCount) + count(usage.thoughtsTokenCount);
  const total = Math.max(count(usage.totalTokenCount), input + output);
  let cost: number | null = null;
  try {
    const rate = JSON.parse(
      process.env.GEMINI_MODEL_COSTS_USD_PER_MILLION || "{}",
    )[model];
    if (
      rate &&
      [rate.input, rate.output].every(
        (n) => typeof n === "number" && Number.isFinite(n) && n >= 0,
      )
    )
      cost = (input * rate.input + output * rate.output) / 1e6;
  } catch {
    /* Missing rates remain unknown. */
  }
  const verified =
    typeof usage.costUsd === "number" &&
    Number.isFinite(usage.costUsd) &&
    usage.costUsd >= 0;
  return {
    input,
    output,
    total,
    cost: verified ? usage.costUsd! : cost,
    verified,
  };
}
export async function persistModelCost(
  database: SupabaseClient,
  user: Viewer,
  key: string,
  model: string,
  usage: ModelUsage,
  reservation?: string,
) {
  const measured = modelCost(model, usage);
  const { error } = await database.from("provider_cost_events").upsert(
    {
      organization_id: user.orgId,
      event_key: key,
      task_id: modelScope.getStore()?.task,
      category: "ai",
      provider: usage.provider || "gemini",
      upstream_provider: usage.upstreamProvider,
      cached_tokens: usage.cachedContentTokenCount || 0,
      reasoning_tokens: usage.thoughtsTokenCount || 0,
      escalated: usage.escalated || false,
      evidence_reference: usage.generationId,
      model,
      tokens_in: measured.input,
      tokens_out: measured.output,
      quantity: measured.total,
      cost_usd: measured.cost,
      cost_status: measured.verified
        ? "verified"
        : measured.cost === null
          ? "unknown"
          : "estimated",
      policy_version: workCreditPolicy().id,
    },
    { onConflict: "organization_id,event_key", ignoreDuplicates: true },
  );
  if (error)
    throw new AppError(
      "Provider usage could not be recorded. Your work is saved.",
      503,
    );
  if (reservation)
    await settleAllowance(
      database,
      reservation,
      tokenCredits(measured.total, model),
    );
}
