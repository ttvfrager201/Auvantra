begin;
create table public.ai_job_batch_items(
 job_id uuid not null references public.ai_jobs(id),position integer not null,item_index integer not null,
 organization_id uuid not null,user_id uuid not null,account_id text not null,tool text not null,version text not null,
 source_id text,target jsonb not null,requested_action jsonb not null,fingerprint text not null,
 state text not null check(state in ('in_flight','confirmed','failed','unknown')),provider_id text,provider_result jsonb,failure text,retry_eligible boolean not null default false,
 primary key(job_id,position,item_index),unique(organization_id,user_id,account_id,fingerprint)
);
alter table public.ai_job_batch_items enable row level security;
create policy batch_owner_read on public.ai_job_batch_items for select to authenticated using(user_id=auth.uid() and public.is_org_owner(organization_id));
grant select on public.ai_job_batch_items to authenticated;
grant all on public.ai_job_batch_items to service_role;
alter function public.ai_job_mutate(uuid,uuid,text,jsonb) rename to ai_job_mutate_before_batch;
revoke all on function public.ai_job_mutate_before_batch(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
create function public.ai_job_mutate(p_id uuid,p_token uuid,p_operation text,p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs;a jsonb;items jsonb;item jsonb;result jsonb;n integer;i integer;row_result jsonb;target jsonb;
begin
 select * into j from public.ai_jobs where id=p_id for update;
 if p_operation='dispatch' and j.state#>'{pending,batch}' is not null then
  a:=j.state->'pending';items:=a->'args'->(a#>>'{batch,contract,itemsField}');
  if jsonb_typeof(items) is distinct from 'array' or a#>>'{batch,jobId}' is distinct from j.id::text or (a#>>'{batch,jobVersion}')::integer is distinct from j.job_version then raise exception 'Batch approval binding changed';end if;
  n:=jsonb_array_length(items);
  if n<>(a#>>'{batch,itemCount}')::integer or n<1 or n>(a#>>'{batch,contract,maxItems}')::integer or j.external_actions+n>coalesce((j.definition#>>'{limits,externalActions}')::integer,(j.definition#>>'{limits,steps}')::integer) then raise exception 'Batch exceeds configured change limits';end if;
  begin
  result:=public.ai_job_mutate_before_batch(p_id,p_token,p_operation,p_payload);
  target:=(a->'args')-(a#>>'{batch,contract,itemsField}');i:=0;
  for item in select jsonb_array_elements(items) loop
   insert into public.ai_job_batch_items(job_id,position,item_index,organization_id,user_id,account_id,tool,version,source_id,target,requested_action,fingerprint,state)
   values(j.id,j.cursor,i,j.organization_id,j.user_id,a->>'accountId',a->>'tool',a->>'version',coalesce(item->>'source_id',item->>'id',i::text),target,item,md5(jsonb_build_object('tool',a->'tool','target',target,'item',item)::text),'in_flight');i:=i+1;
  end loop;
  update public.ai_jobs set external_actions=external_actions+n-1 where id=j.id returning to_jsonb(ai_jobs.*) into result;
  return result;
  exception when unique_violation then raise exception 'Batch item already dispatched or reserved; verify its provider receipt before retrying';end;
 end if;
 result:=public.ai_job_mutate_before_batch(p_id,p_token,p_operation,p_payload);
 if p_operation='edit' and p_payload->'batch' is not null then
  if p_payload#>>'{batch,jobId}' is distinct from p_id::text or (p_payload#>>'{batch,jobVersion}')::integer is distinct from (result->>'job_version')::integer or (p_payload#>>'{batch,itemCount}')::integer is distinct from jsonb_array_length(p_payload->'arguments'->(p_payload#>>'{batch,contract,itemsField}')) then raise exception 'Batch edit binding changed';end if;
  update public.ai_jobs set state=jsonb_set(state,'{pending,batch}',p_payload->'batch') where id=p_id returning to_jsonb(ai_jobs.*) into result;
  update public.ai_job_steps set action=result#>'{state,pending}' where job_id=p_id and position=(result->>'cursor')::integer;
 end if;
 if p_operation='receipt' then
  for row_result in select jsonb_array_elements(coalesce(p_payload#>'{output,batchItems}','[]')) loop
   update public.ai_job_batch_items set state=case when row_result->>'state'='confirmed' and nullif(btrim(row_result->>'providerId'),'') is null then 'unknown' when row_result->>'state' in ('confirmed','failed','unknown') then row_result->>'state' else 'unknown' end,provider_id=row_result->>'providerId',provider_result=row_result->'providerResult',failure=row_result->>'failure',retry_eligible=false
   where job_id=p_id and position=(p_payload->>'position')::integer and item_index=(row_result->>'index')::integer;
  end loop;
  update public.ai_job_batch_items b set state='unknown',failure='Provider identifier reused for multiple input records',retry_eligible=false where b.job_id=p_id and b.position=(p_payload->>'position')::integer and b.provider_id in (select provider_id from public.ai_job_batch_items where job_id=p_id and position=(p_payload->>'position')::integer and state='confirmed' group by provider_id having count(*)>1);
  update public.ai_job_batch_items set state='unknown',failure='No verified item receipt',retry_eligible=false where job_id=p_id and position=(p_payload->>'position')::integer and state='in_flight';
  if exists(select 1 from public.ai_job_batch_items where job_id=p_id and position=(p_payload->>'position')::integer and state<>'confirmed') then
   update public.ai_jobs set status=case when exists(select 1 from public.ai_job_batch_items where job_id=p_id and state='unknown') then 'uncertain' else 'blocked' end,error='Batch partially verified. Saved successes will not be repeated; reconcile unresolved items before retry.',state=jsonb_set(state,'{outcome}','"partially_completed"'),lease_token=null,lease_until=null where id=p_id and status='queued' returning to_jsonb(ai_jobs.*) into result;
  end if;
 end if;
 if p_operation='finish' and p_payload->>'status'='completed' and exists(select 1 from public.ai_job_batch_items where job_id=p_id and state<>'confirmed') then raise exception 'Batch items remain unverified';end if;
 return result;
end $$;
revoke all on function public.ai_job_mutate(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ai_job_mutate(uuid,uuid,text,jsonb) to service_role;
create function public.ai_job_batch_ready() returns boolean language sql stable as $$select true$$;
revoke all on function public.ai_job_batch_ready() from public,anon,authenticated;
grant execute on function public.ai_job_batch_ready() to service_role;
create function public.ai_job_batch_outcome_unknown() returns trigger language plpgsql security definer set search_path='' as $$begin
 if new.status in ('uncertain','cancelled') then update public.ai_job_batch_items set state='unknown',failure='Provider outcome must be reconciled before retry',retry_eligible=false where job_id=new.id and state='in_flight';end if;return new;end $$;
create trigger batch_unknown_outcome after update of status on public.ai_jobs for each row execute function public.ai_job_batch_outcome_unknown();
notify pgrst, 'reload schema';
commit;
