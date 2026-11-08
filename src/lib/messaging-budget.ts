import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "./types";
import {
  actionPolicy,
  enforcePolicy,
  IntentPolicyError,
  policyResult,
} from "./intent-policy";
/** Reserve before dispatch, across employees, jobs, apps and worker restarts. */
export async function reserveMessaging(
  database: SupabaseClient,
  user: Viewer,
  tool: string,
  args: Record<string, unknown>,
  write: boolean,
) {
  enforcePolicy(actionPolicy(tool, args, write));
  if (!write || !/send|reply|mail|message|draft/i.test(tool)) return;
  const { error } = await database.rpc("reserve_operational_message", {
    p_org: user.orgId,
    p_actor: user.id,
  });
  if (error)
    throw new IntentPolicyError(
      policyResult(
        "NEEDS_CLARIFICATION",
        "MESSAGING_BUDGET",
        "The workspace messaging safeguard requires review before more messages can be sent. No message was sent.",
      ),
    );
}
