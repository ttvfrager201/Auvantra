-- Preserve structured failure diagnostics inside the durable step receipt.
begin;
create or replace function public.ai_job_mutate(p_id uuid,p_token uuid,p_operation text,p_payload jsonb default '{}') returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; a jsonb; s public.ai_job_steps; n integer; mx integer; changed integer; begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found then raise exception 'Job not found'; end if;
 -- Controls use verified server identity, checked again against authoritative membership.
 if p_operation in ('pause','resume','cancel','retry','approve','reject','edit') then
  if j.user_id::text is distinct from p_payload->>'actor' or j.organization_id::text is distinct from p_payload->>'organization' or not exists(select 1 from public.organization_members where organization_id=j.organization_id and user_id=j.user_id and role='owner') then raise exception 'Job access denied'; end if;
  if p_operation in ('approve','reject','edit') then
   if j.status<>'waiting_approval' or (j.state->>'approvalExpires')::timestamptz<=now() then raise exception 'Approval is unavailable or expired'; end if;
   if p_payload->>'expectedHash' is distinct from j.state->>'pendingHash' then raise exception 'The proposed action changed; review it again'; end if;
   if p_operation='approve' then j.state=jsonb_set(j.state,'{approvedHash}',to_jsonb(j.state->>'pendingHash')); j.status='queued';
   elsif p_operation='reject' then j.status='cancelled'; j.error='Action rejected. No external change was made.';
   else
    -- Edits can only change arguments. Identity, version and source evidence remain server-owned.
    j.state=jsonb_set(j.state,'{pending,args}',p_payload->'arguments')-'approvedHash';
    j.state=jsonb_set(j.state,'{pendingHash}',p_payload->'newHash');
    update public.ai_job_steps set action=j.state->'pending',updated_at=now() where job_id=j.id and position=j.cursor;
   end if;
  elsif p_operation='cancel' then j.status='cancelled';
  elsif p_operation='pause' then
   if j.status not in ('queued','running','watching') then raise exception 'This job cannot be paused'; end if; j.status='paused';
  elsif p_operation='resume' then
   if j.status<>'paused' then raise exception 'Only paused jobs can resume'; end if;
   if exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='dispatched' and (action->>'write')::boolean) then raise exception 'An external write is still unresolved'; end if;
   j.status=case when j.event_instance is not null then 'watching' else 'queued' end;
  else
   if j.status<>'blocked' then raise exception 'Only blocked jobs can retry. Unknown writes require reconciliation.'; end if;
   if exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='dispatched' and (action->>'write')::boolean) then raise exception 'An external write is unresolved'; end if;
   j.status='queued'; j.error=null;
  end if;
  j.lease_token=null; j.lease_until=null; j.available_at=now();
  perform public.ai_job_log(j,p_operation,case p_operation when 'approve' then 'Action approved. The employee will resume.' when 'edit' then 'Proposed content edited. Review the updated action before approving.' else initcap(p_operation)||' requested.' end);
 else
  if p_operation='receipt' then
   -- Retain late receipts after cancellation without reviving the cancelled job.
   select * into s from public.ai_job_steps where job_id=j.id and position=(p_payload->>'position')::integer for update;
   if s.dispatch_token is distinct from p_token then raise exception 'Receipt does not match the dispatched operation'; end if;
   update public.ai_job_steps set output=p_payload->'output',status='completed',updated_at=now() where job_id=j.id and position=s.position;
   update public.ai_job_effects set status='confirmed' where job_id=j.id and position=s.position;
   if j.status<>'running' or j.lease_token is distinct from p_token then return to_jsonb(j); end if;
  elsif j.status<>'running' or j.lease_token is distinct from p_token or j.lease_until<=now() then raise exception 'Execution lease is no longer active'; end if;
  if p_operation='charge' then
   n=coalesce((p_payload->>'count')::integer,1); if n<1 then raise exception 'Invalid charge'; end if;
   if p_payload->>'kind'='model' then j.model_calls=j.model_calls+n; mx=(j.definition#>>'{limits,modelCalls}')::integer; if j.model_calls>mx then raise exception 'Gemini request budget reached'; end if;
   elsif p_payload->>'kind'='tool' then j.tool_calls=j.tool_calls+n; mx=(j.definition#>>'{limits,toolCalls}')::integer; if j.tool_calls>mx then raise exception 'Tool request budget reached'; end if;
   else raise exception 'Unknown budget'; end if;
  elsif p_operation='plan' then
   j.state=jsonb_set(j.state,'{planned}',p_payload->'step');
   insert into public.ai_job_steps(job_id,position,organization_id,user_id,status,step) values(j.id,j.cursor,j.organization_id,j.user_id,'planned',p_payload->'step') on conflict(job_id,position) do update set step=excluded.step;
  elsif p_operation='prepare' then
   j.state=jsonb_set(j.state,'{pending}',p_payload->'action');
   j.state=jsonb_set(j.state,'{pendingHash}',p_payload->'hash');
   update public.ai_job_steps set action=p_payload->'action',status='prepared',updated_at=now() where job_id=j.id and position=j.cursor;
  elsif p_operation='review' then
   j.status='waiting_approval'; j.state=jsonb_set(j.state,'{approvalExpires}',to_jsonb((now()+interval '24 hours')::text));
  elsif p_operation='dispatch' then
   a=j.state->'pending'; if a is null then raise exception 'No prepared action'; end if;
   if (a->>'approval')::boolean and (j.state->>'approvedHash' is distinct from j.state->>'pendingHash' or (j.state->>'approvalExpires')::timestamptz<=now()) then raise exception 'Fresh approval is required'; end if;
   if (a->>'write')::boolean then
    j.external_actions=j.external_actions+1;
    if j.external_actions>coalesce((j.definition#>>'{limits,externalActions}')::integer,(j.definition#>>'{limits,steps}')::integer) then raise exception 'External action budget reached'; end if;
    insert into public.ai_job_effects(organization_id,user_id,account_id,fingerprint,source_key,job_id,position) values(j.organization_id,j.user_id,a->>'accountId',p_payload->>'fingerprint',p_payload->>'sourceKey',j.id,j.cursor) on conflict do nothing;
    get diagnostics changed=row_count; if changed<>1 then raise exception 'This external action or source was already dispatched. Inspect its previous result.'; end if;
   end if;
   update public.ai_job_steps set status='dispatched',dispatch_token=p_token,updated_at=now() where job_id=j.id and position=j.cursor;
  elsif p_operation in ('receipt','processed','failure','advance') then
   if p_operation='advance' and not exists(select 1 from public.ai_job_steps where job_id=j.id and position=j.cursor and status='completed') then raise exception 'No completed receipt to resume'; end if;
   if p_operation='processed' then update public.ai_job_steps set output=p_payload->'output',status='completed',updated_at=now() where job_id=j.id and position=j.cursor;
   elsif p_operation='failure' then insert into public.ai_job_steps(job_id,position,organization_id,user_id,status,error,output) values(j.id,j.cursor,j.organization_id,j.user_id,'failed',p_payload->>'error',jsonb_build_object('diagnostic',p_payload->'diagnostic')) on conflict(job_id,position) do update set status='failed',error=excluded.error,output=excluded.output,updated_at=now(); end if;
   j.cursor=j.cursor+1; j.state='{}'; j.status='queued';
   j.attempts=case when p_operation='failure' then j.attempts+1 else 0 end;
   j.available_at=now()+make_interval(secs=>coalesce((p_payload->>'delay')::integer,0));
  elsif p_operation='finish' then
   if p_payload->>'status' not in ('completed','blocked','uncertain') then raise exception 'Invalid terminal state'; end if;
   j.status=p_payload->>'status'; j.error=p_payload->>'error';
   j.state=jsonb_set(j.state,'{outcome}',to_jsonb(coalesce(p_payload->>'outcome',p_payload->>'status')));
  elsif p_operation='release' then j.status='queued';
  else raise exception 'Unknown job operation'; end if;
  j.runtime_ms=j.runtime_ms+coalesce((p_payload->>'elapsed')::bigint,0);
  if p_payload ? 'message' then perform public.ai_job_log(j,p_operation,p_payload->>'message'); end if;
  if j.status<>'running' then j.lease_token=null; j.lease_until=null;
  else j.lease_until=now()+interval '3 minutes'; end if;
 end if;
 update public.ai_jobs set status=j.status,state=j.state,cursor=j.cursor,model_calls=j.model_calls,tool_calls=j.tool_calls,external_actions=j.external_actions,runtime_ms=j.runtime_ms,attempts=j.attempts,lease_token=j.lease_token,lease_until=j.lease_until,available_at=j.available_at,error=j.error,updated_at=now() where id=j.id returning * into j;
 return to_jsonb(j);
end $$;
commit;
