import { nextSchedule, type Schedule } from "../workflows/schema";
import { lockLease, type Lease } from "./store";
import { hash, type Json } from "./effects";
import type { Db, Queries } from "./db";
export type Engine = "legacy" | "runtime";
export interface DispatchOwner {
  engine: Engine;
  key: string;
  write: boolean;
  lease?: Lease;
  itemKey?: string;
}
export const chatKey = (user: string, conversation: string, request: string) =>
  hash(["chat", user, conversation, request]);
export function occurrenceKey(source: string, occurrence: string) {
  return hash(["automation", source, occurrence]);
}
// Both schedulers advance from the persisted occurrence even when their polls land milliseconds apart.
export function afterOccurrence(schedule: Schedule, due: number, now: number) {
  if (schedule.kind !== "interval") return nextSchedule(schedule, now);
  const interval = schedule.minutes * 60000;
  return due + (Math.max(0, Math.floor((now - due) / interval)) + 1) * interval;
}
export function workflowKey(id: string, key: string) {
  const occurrence = key.startsWith("schedule:")
    ? "schedule:" + new Date(Number(key.slice(9))).toISOString()
    : key;
  return occurrenceKey("import/wf_versions/" + id, occurrence);
}
export function jobKey(j: {
  id: string;
  parent_id: string | null;
  request_key?: string;
}) {
  if (!j.parent_id) return occurrenceKey("import/ai_jobs/" + j.id, "initial");
  if (!j.request_key?.endsWith(":" + j.parent_id))
    throw new Error("Unmapped job occurrence");
  const raw = j.request_key.slice(0, -j.parent_id.length - 1);
  return occurrenceKey(
    "import/ai_jobs/" + j.parent_id,
    raw.startsWith("schedule:")
      ? "schedule:" + new Date(raw.slice(9)).toISOString()
      : "event:" + raw,
  );
}
export async function owner(
  db: Queries,
  org: string,
  key: string,
  engine: Engine,
  operation: string | null = null,
) {
  const [row] = await db.query<{ engine: Engine }>(
    "select public.rt_admission($1,$2,$3,$4) engine",
    [org, key, engine, operation],
  );
  return row.engine;
}
export async function guardedDispatch<T>(
  db: Db,
  org: string,
  b: DispatchOwner,
  action: { tool: string; accountId: string; args: Record<string, unknown> },
  call: () => Promise<T>,
  confirmed: (r: T) => boolean,
) {
  const operation = b.write
    ? hash([
        action.accountId,
        action.tool,
        action.args as Json,
        ...(b.itemKey ? [b.itemKey] : []),
      ])
    : null;
  await db.transaction(async (tx) => {
    if (b.lease) await lockLease(tx, b.lease);
    if ((await owner(tx, org, b.key, b.engine, operation)) !== b.engine)
      throw new Error("Execution belongs to another engine");
  });
  const result = await call();
  if (operation && confirmed(result)) {
    await db.transaction(async (tx) => {
      if (b.lease) await lockLease(tx, b.lease);
      await tx.query("select public.rt_confirm_write($1,$2,$3,$4)", [
        org,
        b.key,
        operation,
        b.engine,
      ]);
    });
  }
  return result;
}
async function choose(
  db: Queries,
  org: string,
  key: string,
  fallback: Engine,
  channel: "chat" | "automation" | "pinned",
) {
  const [r] = await db.query<{ engine: Engine }>(
    "select public.rt_choose_engine($1,$2,$3,$4) engine",
    [org, key, fallback, channel],
  );
  return r.engine;
}
export async function routeOwner(
  db: Queries,
  org: string,
  key: string,
  fallback: Engine,
  prior?: { conversation: string; request: string },
) {
  if (prior) {
    const [seen] = await db.query<{ runtime: boolean; legacy: boolean }>(
      "select exists(select 1 from public.rt_chat_turns where org_id=$1 and user_id=public.rt_subject($1) and conversation_id=$2 and request_id=$3) runtime,exists(select 1 from public.chat_messages m join public.chat_conversations c on c.id=m.conversation_id where c.organization_id=$1 and c.user_id=public.rt_subject($1) and c.id=$2 and m.request_id=$3) legacy",
      [org, prior.conversation, prior.request],
    );
    if (seen.runtime || seen.legacy)
      return owner(db, org, key, seen.runtime ? "runtime" : "legacy");
  }
  return choose(db, org, key, fallback, "chat");
}
export async function scheduleOwner(
  db: Queries,
  org: string,
  key: string,
  fallback: Engine,
  mapped: boolean,
) {
  return choose(db, org, key, fallback, mapped ? "automation" : "pinned");
}
/** Both registration facades address the same provider subscription for an account and event type. */
export async function registerTrigger<T>(
  db: Db,
  org: string,
  engine: Engine,
  accountId: string,
  event: string,
  call: () => Promise<T>,
  confirmed: (result: T) => boolean,
  lease?: Lease,
) {
  const key = hash(["trigger-registration", accountId, event]);
  return guardedDispatch(
    db,
    org,
    { key, engine, write: true, lease },
    { accountId, tool: "registerTrigger", args: { event } },
    call,
    confirmed,
  );
}
