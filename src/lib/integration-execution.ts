import { guardedDispatch, type DispatchOwner } from "./runtime/ownership";
import { memberDb } from "./runtime/member-db";
import { confirmedToolResult } from "./workflows/tool-contract";
import "server-only";
import { getComposio, composioUserId } from "./composio";
import type { Viewer } from "./types";
import type { Action } from "./workflows/schema";

/** Last dispatch boundary after caller-specific approval, authorization and durable claim. */
export function dispatchIntegrationAction(
  viewer: Viewer,
  action: Pick<Action, "tool" | "accountId" | "version" | "args">,
  signal: AbortSignal,
  ownership: DispatchOwner,
) {
  signal.throwIfAborted();
  if (!action.accountId || !action.version || action.version === "latest")
    throw new Error(
      "Execution requires a bound account and immutable tool version.",
    );
  return guardedDispatch(
    memberDb(viewer.id),
    viewer.orgId,
    ownership,
    action,
    () =>
      getComposio()
        .getClient()
        .withOptions({ maxRetries: 0 })
        .tools.execute(
          action.tool,
          {
            user_id: composioUserId(viewer),
            connected_account_id: action.accountId,
            version: action.version,
            arguments: action.args,
          },
          { signal },
        ),
    (result) => !!result.log_id && confirmedToolResult(result),
  );
}
