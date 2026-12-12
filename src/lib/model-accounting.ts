import "server-only";
import { modelScope } from "./model-context";

import type { ModelUsage } from "./model-protocol";

import { TARGET_MARGIN } from "./billing-finances";
import { workspaceEntitlement } from "./billing";
import { persistModelCost } from "./provider-costs";
import { db } from "./db";
import { recordModelUsage } from "./workspace-usage";
import { reserveAllowance, tokenCredits } from "./usage-reservations";
import { AppError } from "./security";
async function accounting() {
  const scope = modelScope.getStore();
  if (!scope)
    throw new AppError(
      "Model request lacks a workspace billing identity.",
      503,
    );
  const { workerDatabase } = await import("./workflows/services");
  return { ...scope, database: workerDatabase() };
}
export async function internalMeter(
  requestBytes: number,
  outputLimit: number,
  model: string,
) {
  const { user, database, task } = await accounting();
  const key = task + ":internal:" + crypto.randomUUID();
  const reservation = await reserveAllowance(
    database,
    user,
    "work_credits",
    key,
    tokenCredits(requestBytes + outputLimit + 512, model),
  );
  return async (usage: ModelUsage, actualModel: string) => {
    recordModelUsage(db(), user.orgId, key, actualModel, usage);
    await persistModelCost(
      database,
      user,
      key,
      actualModel,
      usage,
      reservation,
    );
  };
}

/** The same price ceilings are sent to OpenRouter's provider selector. Unknown
 * outcomes retain their upper-bound reservation until invoice reconciliation. */
export async function reserveModelSpend(upperBound: number) {
  const { user, database, task } = await accounting();
  const entitlement = await workspaceEntitlement(database, user);
  const expense = Number(process.env.MODEL_OPERATING_EXPENSE_USD || "0");
  const budget = entitlement.priceCents
    ? (entitlement.priceCents / 100) * (1 - TARGET_MARGIN)
    : Number(process.env.MODEL_FREE_BUDGET_USD ?? "0");
  if (![expense, budget, upperBound].every((n) => Number.isFinite(n) && n >= 0))
    throw new Error("Invalid model cost limit");
  const id = crypto.randomUUID();
  const reserved = await database.rpc("ai_reserve_model_spend", {
    p_id: id,
    p_org: user.orgId,
    p_period: entitlement.periodStart,
    p_budget: Math.max(0, budget - expense),
    p_bound: upperBound,
    p_task: task,
  });
  if (reserved.error)
    throw new AppError(
      reserved.error.message.includes("MODEL_COST_LIMIT")
        ? "Workspace provider cost limit reached."
        : "Model spending reservation unavailable.",
      503,
    );
  return async (cost: number) => {
    const r = await database.rpc("ai_settle_model_spend", {
      p_id: id,
      p_cost: cost,
    });
    if (r.error)
      throw new AppError("Model spending settlement unavailable.", 503);
  };
}
