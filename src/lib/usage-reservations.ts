import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import { workspaceEntitlement } from "./billing";
import { workCreditPolicy } from "./work-credit-policy";
import { AppError } from "./security";

export const CREDIT_POLICY = "2026-11-08-v2";
// Resource units, not a fixed dollar price: one credit per 1,000 observed
// Gemini tokens (including thought tokens), rounded up; one per tool attempt.
export function tokenCredits(tokens: number, model?: string) {
  if (!Number.isSafeInteger(tokens) || tokens < 0)
    throw new Error("Invalid token quantity");
  const policy = workCreditPolicy().definition;
  return Math.ceil(
    (tokens * (model ? policy.modelMultipliers[model] || 1 : 1)) /
      policy.tokensPerCredit,
  );
}
export async function reserveAllowance(
  database: SupabaseClient,
  user: Viewer,
  meter: "chat_messages" | "work_credits" | "workflow_runs",
  key: string,
  quantity = 1,
  allowPartial = false,
) {
  const plan = await workspaceEntitlement(database, user);
  const policy = workCreditPolicy();
  const savedPolicy = await database
    .from("billing_credit_policies")
    .upsert(
      { id: policy.id, definition: policy.definition },
      { onConflict: "id", ignoreDuplicates: true },
    );
  if (savedPolicy.error)
    throw new AppError("The work-credit policy could not be recorded.", 503);
  const limit =
    meter === "chat_messages"
      ? plan.chatMessages
      : meter === "workflow_runs"
        ? plan.workflowRuns
        : plan.workCredits;
  const result = await database.rpc("ai_reserve_allowance", {
    p_org: user.orgId,
    p_user: user.id,
    p_meter: meter,
    p_key: key,
    p_quantity: quantity,
    p_limit: limit,
    p_period: plan.periodStart,
    p_policy: policy.id,
    p_allow_partial: allowPartial,
  });
  if (result.error)
    throw new AppError(
      result.error.message.includes("USAGE_LIMIT_REACHED")
        ? `You've used all ${limit.toLocaleString()} ${meter.replaceAll("_", " ")} on ${plan.plan}. Upgrade in Billing & usage to continue.`
        : "Usage reservation is unavailable. Your work is saved.",
      result.error.message.includes("USAGE_LIMIT_REACHED") ? 429 : 503,
    );
  return result.data as string;
}
export async function settleAllowance(
  database: SupabaseClient,
  reservation: string,
  actual: number,
) {
  const { error } = await database.rpc("ai_settle_allowance", {
    p_id: reservation,
    p_actual: actual,
  });
  if (error)
    throw new AppError(
      "Usage settlement is unavailable. Your work is saved.",
      503,
    );
}
