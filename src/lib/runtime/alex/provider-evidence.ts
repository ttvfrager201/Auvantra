import { confirmedToolResult } from "../../workflows/tool-contract";
import { reserveMessaging } from "../../messaging-budget";
import { IntentPolicyError } from "../../intent-policy";
import { providerFault, ToolError, type Json } from "../effects";
import { cleanData } from "./context";

export async function reserveBeforeMessagingDispatch(
  ...params: Parameters<typeof reserveMessaging>
) {
  try {
    await reserveMessaging(...params);
  } catch (error) {
    // Only valid before business provider I/O. A rejected reservation did not send a message.
    throw new ToolError(
      403,
      true,
      error instanceof IntentPolicyError &&
        error.policy.reasonCode === "MESSAGING_BUDGET"
        ? "MESSAGING_BUDGET"
        : "MESSAGING_POLICY",
    );
  }
}

export function providerEvidence(
  result: {
    successful?: unknown;
    error?: unknown;
    data: unknown;
    log_id?: string | null;
  },
  write: boolean,
  _outputSchema: unknown,
) {
  if (!confirmedToolResult(result)) throw providerFault(result);
  if (write && !result.log_id) throw new ToolError(502);
  // The executor validates write output for downstream steps after saving the receipt.
  return {
    summary: cleanData(result.data as Json),
    providerRef: result.log_id ?? undefined,
  };
}
