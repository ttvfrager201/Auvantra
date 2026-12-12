import type { Db } from "../db";
import { hash, type Json } from "../effects";

/** Look up the reviewed action without approving or dispatching anything. */
export async function approvalStatus(
  db: Db,
  org: string,
  user: string,
  token: string,
) {
  const [prefix, id, digest, ...rest] = token.split(":");
  if (prefix !== "rt" || !id || !digest || rest.length)
    throw new Error("Invalid approval");
  return db.transaction(async (tx) => {
    const [a] = await tx.query<{
      run_id: string;
      node_id: string;
      status: string;
      expired: boolean;
      review: {
        tool: string;
        toolkit: string;
        account: string;
        version: string;
        args: Json;
      };
    }>(
      `select a.run_id,a.node_id,a.status,a.expires_at<=now() expired,a.review
      from public.rt_approvals a join public.rt_chat_turns t on (t.org_id,t.id)=(a.org_id,a.run_id)
      where a.org_id=$1 and a.requested_for=$2 and t.user_id=$2 and a.id=$3 and a.action_hash=$4`,
      [org, user, id, digest],
    );
    if (!a?.review) throw new Error("Approval unavailable");
    const { tool, toolkit, account, version, args } = a.review;
    const matches = await tx.query<{
      run: string;
      effect: string | null;
      receipt_at: Date | string | null;
      answer: string | null;
    }>(
      `select r.status run,e.status effect,s.created_at receipt_at,
      (select data->>'text' from public.rt_events where org_id=r.org_id and run_id=r.id
        and type='chat' and data->>'type'='delta' order by id desc limit 1) answer
      from public.rt_runs r left join public.rt_effects e on e.org_id=r.org_id and e.run_id=r.id
        and e.node_id=$3 and e.toolkit=$4 and e.tool=$5 and e.tool_version=$6 and e.account_id=$7 and e.args_hash=$8
      left join public.rt_receipts s on (s.org_id,s.effect_id)=(e.org_id,e.id)
      where r.org_id=$1 and r.id=$2 and r.user_id=$9 limit 2`,
      [
        org,
        a.run_id,
        a.node_id,
        toolkit,
        tool,
        version,
        account,
        hash(args),
        user,
      ],
    );
    const [row] = matches;
    if (!row) throw new Error("Approval unavailable");
    const running = row.run === "running" || row.run === "queued";
    if (
      a.status === "pending" &&
      !a.expired &&
      (running || row.run === "blocked")
    )
      return { pending: true, poll: false };
    const confirmed =
      matches.length === 1 &&
      a.status === "approved" &&
      row.effect === "succeeded" &&
      !!row.receipt_at;
    const uncertain =
      matches.length !== 1 ||
      row.effect === "unknown" ||
      (row.effect === "succeeded" && !confirmed) ||
      (row.effect === "dispatched" && !running);
    const queued =
      !confirmed &&
      !uncertain &&
      running &&
      a.status === "approved" &&
      (!row.effect || row.effect === "planned" || row.effect === "dispatched");
    const expired = a.status === "pending" && a.expired;
    return {
      pending: false,
      poll: running,
      message: running ? "Approval recorded. Checking execution." : row.answer,
      receipt: {
        tool,
        toolkit,
        name: tool,
        successful: confirmed,
        at: row.receipt_at
          ? new Date(row.receipt_at).toISOString()
          : new Date().toISOString(),
        executionState: uncertain
          ? "unconfirmed"
          : queued
            ? "queued"
            : expired
              ? "expired"
              : undefined,
        preview: "",
      },
    };
  });
}
