/** Disposable local database only. No provider calls or cloud credentials. */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const name = `agentos-intent-safety-${process.pid}`;
const docker = (args: string[], input?: string) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
const sql = (input: string) =>
  docker(
    [
      "exec",
      "-i",
      name,
      "psql",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    input,
  );
async function main() {
  try {
    docker([
      "run",
      "-d",
      "--name",
      name,
      "-e",
      "POSTGRES_PASSWORD=disposable-test-only",
      "postgres:17-alpine",
    ]);
    for (let i = 0; i < 40; i++) {
      try {
        docker([
          "exec",
          name,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          "postgres",
        ]);
        break;
      } catch {
        if (i === 39) throw new Error("Local database startup failed");
        await delay(500);
      }
    }
    for (const file of [
      "scripts/support/jobs-bootstrap.sql",
      "supabase/migrations/202610240001_foundation.sql",
      "supabase/migrations/202610240002_employee_storage.sql",
      "supabase/migrations/202610300001_autonomous_jobs.sql",
      "supabase/migrations/202611030001_job_diagnostics.sql",
      "scripts/support/jobs-fixtures.sql",
      "supabase/migrations/202611060001_campaign_delivery.sql",
    ])
      sql(readFileSync(file, "utf8"));
    sql(`insert into public.ai_jobs(id,organization_id,user_id,employee_id,objective,mode,status,definition,request_key,next_at)
  select ('40000000-0000-4000-8000-00000000000'||n)::uuid,'20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',case when n=4 then 'Notify internal operations team' else 'Prepare an email campaign' end,'review',case n when 1 then 'queued' when 2 then 'completed' when 3 then 'cancelled' else 'queued' end,'{}','seed'||n,now() from generate_series(1,4)n;
  insert into public.campaign_deliveries(id,organization_id,user_id,employee_id,source_hash,source,status,approved_hash)
  select id,organization_id,user_id,employee_id,id::text,'[]','running','previous-approval' from public.ai_jobs where request_key='seed1';
  insert into public.campaign_recipients(campaign_id,row,organization_id,user_id,recipient,business,subject,body,status) select id,1,organization_id,user_id,'recipient@example.test','business','subject','body','pending' from public.ai_jobs where request_key='seed1';`);
    sql(
      readFileSync(
        "supabase/migrations/202611070001_intent_safety.sql",
        "utf8",
      ),
    );
    sql(`do $$ begin
    if (select status from ai_jobs where request_key='seed1') <> 'blocked' then raise exception 'Pending campaign not blocked';end if;
    if exists(select 1 from ai_jobs where request_key='seed1' and next_at is not null) then raise exception 'Scheduled dispatch retained';end if;
    if (select status from ai_jobs where request_key='seed2') <> 'completed' then raise exception 'Completed history changed';end if;
    if (select status from ai_jobs where request_key='seed3') <> 'cancelled' then raise exception 'Cancelled history changed';end if;
    if (select status from ai_jobs where request_key='seed4') <> 'queued' then raise exception 'Ordinary operation changed';end if;
    if exists(select 1 from campaign_recipients where status='pending') then raise exception 'Pending campaign recipient retained';end if;
    begin update campaign_deliveries set status='running'; raise exception 'FAIL: revived campaign'; exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    begin update campaign_recipients set status='dispatched'; raise exception 'FAIL: dispatched campaign'; exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    begin update ai_jobs set status='queued' where request_key='seed1'; raise exception 'FAIL: revived campaign job'; exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    if has_function_privilege('authenticated','public.reserve_operational_message(uuid,uuid)','execute') then raise exception 'Client budget RPC access';end if;
    if not (select relrowsecurity from pg_class where oid='public.operational_message_reservations'::regclass) then raise exception 'Missing tenant RLS';end if;
    for i in 1..10 loop perform reserve_operational_message('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');end loop;
  end $$;`);
    // New process/connection models a worker restart. The ceiling is durable.
    sql(`do $$ begin
    begin perform reserve_operational_message('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');raise exception 'FAIL: reset budget';exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    perform reserve_operational_message('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002');
    if (select count(*) from operational_message_reservations)<>11 then raise exception 'Budget mismatch';end if;
  end $$;`);
    sql(
      readFileSync(
        "supabase/migrations/202611070002_internal_employee_action.sql",
        "utf8",
      ),
    );
    sql(`update organizations set demo_plan='growth';
  select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
  do $$ declare result jsonb; before_count integer; begin
    select count(*) into before_count from agents;
    result:=create_agents_batch('20000000-0000-4000-8000-000000000001','["Employee1","Employee2"]','internal-test');
    if jsonb_array_length(result)<>2 then raise exception 'Internal creation failed';end if;
    if result->0->>'status'<>'paused' then raise exception 'Employee activated unexpectedly';end if;
    if create_agents_batch('20000000-0000-4000-8000-000000000001','["Employee1","Employee2"]','internal-test')<>result then raise exception 'Replay mismatch';end if;
    if (select count(*) from agents)<>before_count+2 then raise exception 'Duplicate employees created';end if;
    begin perform create_agents_batch('20000000-0000-4000-8000-000000000001','["Employee1"]','other-request');raise exception 'FAIL: duplicate name';exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    begin perform create_agents_batch('20000000-0000-4000-8000-000000000001','["ChangedName"]','internal-test');raise exception 'FAIL: changed replay';exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    begin perform create_agents_batch('20000000-0000-4000-8000-000000000002','["CrossTenant"]','tenant-test');raise exception 'FAIL: foreign workspace';exception when insufficient_privilege then null;end;
    begin perform create_agents_batch('20000000-0000-4000-8000-000000000001',(select jsonb_agg('Employee'||n) from generate_series(3,22)n),'capacity-test');raise exception 'FAIL: capacity bypass';exception when raise_exception then if sqlerrm like 'FAIL:%' then raise;end if;end;
    if (select count(*) from agents)<>before_count+2 then raise exception 'Capacity failure partially created employees';end if;
    if has_function_privilege('anon','public.create_agents_batch(uuid,jsonb,text)','execute') then raise exception 'Anonymous employee action';end if;
  end $$;`);
    sql(`do $$ declare previous text; begin
    if has_function_privilege('authenticated','public.create_agents_batch_for_owner(uuid,uuid,jsonb,text)','execute') then raise exception 'Worker RPC exposed to browser';end if;
    begin perform create_agents_batch_for_owner('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','["ForeignWorker"]','worker-denied');raise exception 'FAIL: forged owner';exception when insufficient_privilege then null;end;
    previous:=current_setting('request.jwt.claim.sub',true);
    perform check_employee_creation_capacity('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','["WorkerEmployee"]','worker-created');
    perform create_agents_batch_for_owner('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','["WorkerEmployee"]','worker-created');
    if nullif(current_setting('request.jwt.claim.sub',true),'') is distinct from nullif(previous,'') then raise exception 'Worker auth context leaked';end if;
  end $$;`);
    console.log(
      "PASS: migration blocks pending campaigns, retains history, rejects dispatch/revival, isolates tenants and persists messaging ceiling across processes. Internal employee creation, paused status, replay, duplicate rejection, tenant isolation and atomic plan limits passed. Zero provider operations.",
    );
  } finally {
    try {
      docker(["rm", "-f", name]);
    } catch {
      /* preserve original failure */
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
