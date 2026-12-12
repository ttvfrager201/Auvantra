import { workflowKey, jobKey, owner } from "../ownership";
import { randomUUID } from "node:crypto";
import { hash, type Json } from "../effects";
import { cleanData } from "../alex/context";
import { loadCatalog, type Authority } from "../validator";
import type { Db } from "../db";
import { save, type Owner, type Trigger } from "./compiler";
import { fromDefinition } from "./legacy";
export interface Source {
  org: string;
  user: string;
  source: string;
  key: string;
  details: Json;
  definition?: { agent: string; value: Json; event?: Trigger; series?: string };
  effect?: {
    status: "succeeded" | "unknown";
    tool: string;
    account?: string;
    version?: string;
    summary?: Json;
  };
}
export async function backfill(
  db: Db,
  o: Pick<Owner, "org" | "user">,
  sources: Source[],
  auth: Authority,
  apply = false,
  verify = false,
) {
  if (
    auth.org !== o.org ||
    sources.some((s) => s.org !== o.org || s.user !== o.user)
  )
    throw new Error("Backfill tenant mismatch");
  const catalog = await loadCatalog(db, o.org);
  const results: { source: string; key: string; disposition: string }[] = [];
  for (const s of sources) {
    let spec,
      disposition = s.effect ? s.effect.status : "historical";
    if (s.definition) {
      try {
        spec = fromDefinition(
          s.definition.value,
          catalog,
          auth,
          s.definition.event,
        );
        disposition = "draft";
      } catch {
        disposition = "needs_recompilation";
      }
    }
    const prepared = spec;
    const digest = hash(JSON.parse(JSON.stringify(s)));
    const data = s.details as Record<string, Json>;
    const executionKey =
      s.source === "wf_runs"
        ? workflowKey(String(data.workflow_id), String(data.request_key))
        : s.source === "ai_jobs"
          ? jobKey({
              id: String(data.id),
              parent_id: data.parent_id ? String(data.parent_id) : null,
              request_key: String(data.request_key),
            })
          : null;
    if (verify) {
      if (executionKey) {
        const [pin] = await db.query(
          "select engine from public.rt_execution_owners where org_id=$1 and user_id=$2 and execution_key=$3",
          [o.org, o.user, executionKey],
        );
        if (pin?.engine !== "legacy")
          throw new Error("Historical ownership mismatch");
      }
      const [r] = await db.query<{
        digest: string;
        details: { disposition: string };
      }>(
        "select digest,details from public.rt_automation_imports where org_id=$1 and owner_id=$2 and source=$3 and source_key=$4",
        [o.org, o.user, s.source, s.key],
      );
      if (r?.digest !== digest || r.details.disposition !== disposition)
        throw new Error("Import identity, content or disposition mismatch");
      if (s.effect) {
        const [e] = await db.query<{ status: string; receipt: boolean }>(
          "select e.status,exists(select 1 from public.rt_receipts r where (r.org_id,r.effect_id)=(e.org_id,e.id)) receipt from public.rt_effects e where e.org_id=$1 and e.idempotency_key=$2",
          [o.org, hash(["history", o.org, o.user, s.source, s.key])],
        );
        if (
          e?.status !== s.effect.status ||
          e.receipt !== (s.effect.status === "succeeded")
        )
          throw new Error("Historical evidence mismatch");
      }
      if (prepared) {
        const [v] = await db.query(
          "select v.id from public.rt_automation_imports i join public.rt_workflow_versions v on v.org_id=i.org_id and v.id::text=i.details->>'version' join public.rt_workflows w on (w.org_id,w.id)=(v.org_id,v.workflow_id) where i.org_id=$1 and w.owner_id=$2 and i.source=$3 and i.source_key=$4 and v.spec_hash=$5",
          [
            o.org,
            o.user,
            "version/" + s.source,
            s.key,
            hash(prepared as unknown as Json),
          ],
        );
        if (!v)
          throw new Error("Workflow owner or compiled definition mismatch");
      }
    }
    if (apply)
      await db.transaction(async (tx) => {
        if (
          executionKey &&
          (await owner(tx, o.org, executionKey, "legacy")) !== "legacy"
        )
          throw new Error("Historical execution ownership conflict");
        const [r] = await tx.query(
          `insert into public.rt_automation_imports(org_id,owner_id,source,source_key,digest,details)
 select $1,$2,$3,$4,$5,$6 where public.rt_subject($1)=$2 on conflict do nothing returning digest`,
          [
            o.org,
            o.user,
            s.source,
            s.key,
            digest,
            JSON.stringify({ disposition, data: cleanData(s.details) }),
          ],
        );
        if (!r) {
          const [old] = await tx.query(
            "select digest from public.rt_automation_imports where org_id=$1 and owner_id=$2 and source=$3 and source_key=$4",
            [o.org, o.user, s.source, s.key],
          );
          if (old?.digest !== digest)
            throw new Error("Source snapshot changed; review before importing");
          disposition = "already_imported";
          return;
        }
        if (prepared && s.definition) {
          const sourceKey =
            "import/" + s.source + "/" + (s.definition.series ?? s.key);
          const [old] = await tx.query<{ id: string; current_version: string }>(
            "select id,current_version from public.rt_workflows where org_id=$1 and owner_id=$2 and source_key=$3 for update",
            [o.org, o.user, sourceKey],
          );
          const v = await save(
            tx,
            { ...o, agent: s.definition.agent },
            prepared,
            {
              source: sourceKey,
              workflow: old?.id,
              base: old?.current_version,
              imported: true,
            },
          );
          await tx.query(
            "insert into public.rt_automation_imports(org_id,owner_id,source,source_key,digest,details) values($1,$2,$3,$4,$5,$6)",
            [
              o.org,
              o.user,
              "version/" + s.source,
              s.key,
              digest,
              JSON.stringify({ workflow: v.workflow_id, version: v.id }),
            ],
          );
        }
        if (s.effect) {
          const key = hash(["history", o.org, o.user, s.source, s.key]),
            run = randomUUID();
          await tx.query(
            "insert into public.rt_runs(id,org_id,user_id,kind,status,request_key,private_chat) values($1,$2,$3,'task','cancelled',$4,true)",
            [run, o.org, o.user, key],
          );
          await tx.query(
            "insert into public.rt_steps(org_id,run_id,node_id,kind,status) values($1,$2,'historical','call',$3)",
            [
              o.org,
              run,
              s.effect.status === "succeeded" ? "succeeded" : "blocked",
            ],
          );
          const [e] = await tx.query<{ id: string }>(
            `insert into public.rt_effects(org_id,run_id,node_id,toolkit,tool,tool_version,effect,account_id,args_hash,idempotency_key,status) values($1,$2,'historical','legacy',$3,$4,'write',$5,$6,$7,$8) returning id`,
            [
              o.org,
              run,
              s.effect.tool,
              s.effect.version ?? "unrecorded",
              s.effect.account ?? null,
              digest,
              key,
              s.effect.status,
            ],
          );
          if (s.effect.status === "succeeded")
            await tx.query(
              "insert into public.rt_receipts(org_id,effect_id,payload_hash,summary) values($1,$2,$3,$4)",
              [
                o.org,
                e.id,
                hash(s.effect.summary ?? null),
                JSON.stringify(cleanData(s.effect.summary ?? null)),
              ],
            );
        }
      });
    results.push({ source: s.source, key: s.key, disposition });
  }
  return results;
}
