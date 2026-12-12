import { Pool } from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Viewer } from "../../types";
import { pgDb } from "../db";
import { approveAction } from "../dispatch";
import { assertEmployeeAccess } from "../../billing";
import { workerDatabase } from "../../workflows/services";
import { AppError } from "../../security";
import { connectedIntegrations } from "../../integrations";
import {
  cancel,
  reconnect,
  enqueue,
  stream,
  turnId,
  type Input,
} from "./turns";
import type { Owner } from "./context";
let pool: Pool | undefined;
export function memberDb(member: string) {
  if (!process.env.RUNTIME_DATABASE_URL)
    throw new Error("Runtime database unavailable");
  pool ??= new Pool({
    connectionString: process.env.RUNTIME_DATABASE_URL,
    max: 12,
    connectionTimeoutMillis: 5000,
  });
  return pgDb(pool, member);
}
export async function enabled(db: SupabaseClient, org: string) {
  const r = await db
    .from("rt_chat_flags")
    .select("enabled")
    .eq("org_id", org)
    .maybeSingle();
  if (r.error && r.error.code !== "PGRST205" && r.error.code !== "42P01")
    throw new AppError("Chat configuration unavailable.", 503);
  return r.data?.enabled === true;
}
const owner = (v: Viewer, i: Input): Owner => ({
  org: v.orgId,
  user: v.id,
  agent: i.agentId,
  conversation: i.conversationId,
});
export async function postTurn(
  req: Request,
  v: Viewer,
  access: SupabaseClient,
  input: Input,
) {
  const a = await access
    .from("agents")
    .select("id")
    .eq("organization_id", v.orgId)
    .eq("id", input.agentId)
    .eq("status", "active")
    .is("deleted_at", null)
    .maybeSingle();
  if (a.error || !a.data)
    throw new AppError("Active employee unavailable.", 404);
  await assertEmployeeAccess(workerDatabase(), v, input.agentId);
  const db = memberDb(v.id),
    o = owner(v, input),
    id = await enqueue(db, o, input);
  let cursor = req.headers.get("last-event-id") ?? "0";
  if (req.headers.get("x-runtime-reconnect") === "1") {
    const accounts = (await connectedIntegrations(v)).accounts;
    const [pause] = await db.query<{ cursor: string }>(
      "select coalesce(max(id),0)::text cursor from public.rt_events where org_id=$1 and run_id=$2 and type='chat' and data->>'type'='done'",
      [o.org, id],
    );
    if (!(await reconnect(db, o, id, new Set(accounts.map((a) => a.id)))))
      throw new AppError("A verified reconnection is required.", 409);
    cursor = pause.cursor;
  }
  return stream(db, o, id, cursor, req);
}
export async function continuation(v: Viewer, conversation: string) {
  const [row] = await memberDb(v.id).query(
    "select t.request_id,case r.status when 'running' then 'processing' else r.status end status from public.rt_chat_turns t join public.rt_runs r on (r.org_id,r.id)=(t.org_id,t.id) where t.org_id=$1 and t.user_id=$2 and t.conversation_id=$3 and r.status in ('queued','running') order by t.created_at desc limit 1",
    [v.orgId, v.id, conversation],
  );
  return row ?? null;
}
export async function resumeStream(
  req: Request,
  v: Viewer,
  conversation: string,
  id: string,
) {
  const db = memberDb(v.id);
  const [r] = await db.query<{ agent_id: string }>(
    "select agent_id from public.rt_runs where org_id=$1 and user_id=$2 and conversation_id=$3 and id=$4",
    [v.orgId, v.id, conversation, id],
  );
  if (!r) throw new AppError("Conversation unavailable.", 404);
  return stream(
    db,
    { org: v.orgId, user: v.id, agent: r.agent_id, conversation },
    id,
    req.headers.get("last-event-id") ??
      new URL(req.url).searchParams.get("after") ??
      "0",
    req,
  );
}
export async function stopTurn(v: Viewer, i: Input) {
  const db = memberDb(v.id),
    o = owner(v, i);
  if (await turnId(db, o, i.requestId)) return cancel(db, o, i.requestId);
  // Persist a pre-send cancellation without starting an external operation.
  const id = await enqueue(db, o, i, true);
  return id && cancel(db, o, i.requestId);
}
export async function approveTurn(v: Viewer, token: string) {
  const [prefix, id, digest, ...rest] = token.split(":");
  if (prefix !== "rt" || rest.length || !id || !digest)
    throw new Error("Invalid approval");
  const db = memberDb(v.id);
  const [a] = await db.query<{
    run_id: string;
    review: { tool: string; toolkit: string };
  }>(
    `select a.run_id,a.review from public.rt_approvals a join public.rt_chat_turns t on (t.org_id,t.id)=(a.org_id,a.run_id)
    where a.org_id=$1 and t.user_id=$2 and a.id=$3 and a.action_hash=$4`,
    [v.orgId, v.id, id, digest],
  );
  if (!a || !(await approveAction(db, v.orgId, a.run_id, id, digest)))
    throw new Error("Approval expired or unavailable");
  return {
    receipt: {
      tool: a.review.tool,
      name: a.review.tool,
      toolkit: a.review.toolkit,
      at: new Date().toISOString(),
      successful: false,
      preview: "Approved and queued. Awaiting execution receipt.",
    },
  };
}
