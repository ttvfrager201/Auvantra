import { canonical } from "../workflows/store";
import { verifiedReads } from "../workflows/receipts";
import type { Action } from "../workflows/schema";
import type { JobStep } from "./schema";
const MAX_READ_AGE_MS = 5 * 60 * 1000;
/** Reuse only this job's exact, successful, complete read. A write invalidates earlier reads. */
export function reusableRead(
  action: Action,
  history: JobStep[],
  now = Date.now(),
) {
  if (action.write || action.approval) return;
  const lastWrite = Math.max(
    -1,
    ...history
      .filter((step) => step.action?.write === true)
      .map((step) => step.position),
  );
  return history
    .filter(
      (step) =>
        step.status === "completed" &&
        verifiedReads([step], action.toolkit, action.accountId).length > 0,
    )
    .reverse()
    .find((step) => {
      const at = Date.parse(step.output?.checkedAt || "");
      return (
        step.position !== undefined &&
        step.position > lastWrite &&
        step.status === "completed" &&
        step.action?.tool === action.tool &&
        step.action.version === action.version &&
        canonical(step.action.args || {}) === canonical(action.args) &&
        Number.isFinite(at) &&
        at <= now &&
        now - at <= MAX_READ_AGE_MS
      );
    });
}
/** Small metadata index, not another copy of provider data or an authorization grant. */
export function readReuseContext(history: JobStep[]) {
  return history
    .filter(
      (step) =>
        step.action?.write === false &&
        step.output?.successful === true &&
        !step.output.truncated,
    )
    .slice(-12)
    .map((step) => ({
      position: step.position,
      toolkit: step.action?.toolkit,
      tool: step.action?.tool,
      accountId: step.action?.accountId,
      arguments: JSON.stringify(step.action?.args || {}).slice(0, 600),
      checkedAt: step.output?.checkedAt,
    }));
}
