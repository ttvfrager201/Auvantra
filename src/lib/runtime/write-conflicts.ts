import { z } from "zod";
import type { Queries } from "./db";
import { hash, type Json } from "./effects";
import type { Action } from "./plan";
import type { Lease } from "./store";
import { classification, type CatalogTool } from "./validator";

// Narrow only single-destination, create-only delivery contracts. A changed
// body, a thread, a CC, a batch or an unfamiliar argument never proves independence.
const contentFields = new Set([
  "body",
  "text",
  "message",
  "subject",
  "is_html",
  "include_signature",
  "user_id",
]);
function destination(t: CatalogTool, args: Json) {
  if (
    classification(t) !== "WRITE" ||
    !Array.isArray(t.effect_hints) ||
    !t.effect_hints.includes("createHint") ||
    t.effect_hints.includes("updateHint") ||
    t.effect_hints.includes("destructiveHint") ||
    !args ||
    typeof args !== "object" ||
    Array.isArray(args)
  )
    return;
  const prefix = t.toolkit.toUpperCase() + "_";
  if (!t.tool.startsWith(prefix)) return;
  const op = t.tool.slice(prefix.length);
  const email = op === "SEND_EMAIL" || op === "SEND_MAIL";
  if (
    !email &&
    !["SEND_MESSAGE", "POST_MESSAGE", "SEND_DIRECT_MESSAGE"].includes(op)
  )
    return;
  if (!email && "user_id" in args) return;
  if (
    Object.entries(args).some(
      ([key, v]) =>
        contentFields.has(key) &&
        typeof v !== "string" &&
        typeof v !== "boolean",
    )
  )
    return;
  const keys = Object.keys(args).filter((k) => !contentFields.has(k));
  if (keys.length !== 1) return;
  const key = keys[0],
    value = args[key],
    props = t.schema.properties;
  if (
    !props ||
    typeof props !== "object" ||
    Array.isArray(props) ||
    !Object.hasOwn(props, key) ||
    typeof value !== "string"
  )
    return;
  if (
    email &&
    ["recipient_email", "to", "to_email"].includes(key) &&
    z.email().safeParse(value).success
  ) {
    const [local, domain] = value.toLowerCase().split("@");
    // Treat subaddresses and common mailbox aliases conservatively.
    const mailbox = local.split("+")[0];
    return [
      "email",
      mailbox.replaceAll(".", ""),
      domain === "googlemail.com" ? "gmail.com" : domain,
    ];
  }
  if (
    !email &&
    ["channel_id", "recipient_id"].includes(key) &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= 128
  )
    return [key, value.toLowerCase()];
}

/** Check historic bound reviews without mutating or reconciling the older effects. */
export async function disjointReviewedDeliveries(
  tx: Queries,
  lease: Lease,
  node: string,
  tool: CatalogTool,
  action: Action,
  args: Json,
  resource: string,
  actionKey: string,
) {
  const target = destination(tool, args);
  if (!target || action.resourceKey !== undefined) return false;
  const [approval] = await tx.query(
    `select a.id from public.rt_approvals a join public.rt_runs r on (r.org_id,r.id)=(a.org_id,a.run_id)
     where a.org_id=$1 and a.run_id=$2 and a.node_id=$3 and a.action_hash=$4 and a.status='approved'
     and r.user_id=public.rt_subject(r.org_id) and a.requested_for=r.user_id and a.decided_by=r.user_id and a.expires_at>clock_timestamp()`,
    [lease.org_id, lease.id, node, actionKey],
  );
  if (!approval) return false;
  type Previous = {
    id: string;
    tool: string;
    toolkit: string;
    tool_version: string;
    account_id: string;
    args_hash: string;
    action_hash: string | null;
    args: Json;
  };
  let after: string | null = null;
  for (;;) {
    const prior: Previous[] = await tx.query<Previous>(
      `select e.id,e.tool,e.toolkit,e.tool_version,e.account_id,e.args_hash,a.action_hash,a.review->'args' args
     from public.rt_effects e left join lateral (
       select a.action_hash,a.review from public.rt_approvals a join public.rt_runs r on (r.org_id,r.id)=(a.org_id,a.run_id)
       where (a.org_id,a.run_id,a.node_id)=(e.org_id,e.run_id,e.node_id) and a.status='approved'
       and r.user_id=public.rt_subject(r.org_id) and a.requested_for=r.user_id and a.decided_by=r.user_id and a.review->>'account'=e.account_id
       and a.review->>'tool'=e.tool and a.review->>'version'=e.tool_version and a.review->>'toolkit'=e.toolkit
       order by a.expires_at desc limit 1
     ) a on true where e.org_id=$1 and e.status='unknown' and e.effect='write' and e.resource_key=$2
       and ($3::uuid is null or e.id>$3) order by e.id limit 16`,
      [lease.org_id, resource, after],
    );
    for (const p of prior) {
      if (
        p.account_id !== action.account ||
        p.tool !== action.tool ||
        p.toolkit !== action.toolkit ||
        p.tool_version !== action.version ||
        !p.args ||
        hash(p.args) !== p.args_hash ||
        hash([p.toolkit, p.tool, p.tool_version, p.account_id, p.args]) !==
          p.action_hash
      )
        return false;
      const other = destination(tool, p.args);
      if (!other || other[0] !== target[0] || hash(other) === hash(target))
        return false;
    }
    if (prior.length < 16) return after !== null || prior.length > 0;
    after = prior[prior.length - 1].id;
  }
}
