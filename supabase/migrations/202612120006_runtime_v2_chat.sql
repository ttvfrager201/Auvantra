begin;
alter table public.rt_runs add column private_chat boolean not null default false;
alter table public.rt_effects add column account_id text;
alter table public.rt_approvals add column review jsonb;
create table public.rt_chat_flags (
  org_id uuid primary key references public.organizations(id), enabled boolean not null default false,
  limits jsonb not null, context_bytes integer not null check(context_bytes between 2048 and 128000)
);
alter table public.rt_chat_flags enable row level security;
revoke all on public.rt_chat_flags from public,anon,authenticated,service_role;
grant select on public.rt_chat_flags to authenticated,rt_worker;
create policy rt_flag_read on public.rt_chat_flags for select using(public.is_org_member(org_id));

create table public.rt_chat_turns (
  id uuid primary key, org_id uuid not null, conversation_id uuid not null, user_id uuid not null, request_id uuid not null,
  round int not null default 0, width int not null default 12, stage text not null default 'route',
  messages jsonb not null default '[]', pending jsonb, diagnostics jsonb, answer text, created_at timestamptz not null default now(),
  unique(org_id,id),unique(org_id,conversation_id,request_id),
  foreign key(org_id,id) references public.rt_runs(org_id,id),
  foreign key(org_id,conversation_id) references public.chat_conversations(organization_id,id),
  foreign key(org_id,user_id) references public.organization_members(organization_id,user_id)
);
alter table public.rt_chat_turns enable row level security;
revoke all on public.rt_chat_turns from public,anon,authenticated,service_role;
grant select,insert,update on public.rt_chat_turns to rt_worker;
create policy rt_turn_owner on public.rt_chat_turns to rt_worker using(public.rt_subject(org_id)=user_id) with check(public.rt_subject(org_id)=user_id);
grant select,insert,update on public.chat_conversations,public.chat_messages to rt_worker;
create policy rt_chat_conversation on public.chat_conversations to rt_worker using(public.rt_subject(organization_id)=user_id) with check(public.rt_subject(organization_id)=user_id);
create policy rt_chat_message on public.chat_messages to rt_worker using(exists(select 1 from public.chat_conversations c where c.id=conversation_id and public.rt_subject(c.organization_id)=c.user_id))
with check(exists(select 1 from public.chat_conversations c where c.id=conversation_id and public.rt_subject(c.organization_id)=c.user_id));

-- Restrict older permissive organization policies for every user-readable source of chat data.
create policy rt_private_run on public.rt_runs as restrictive for select to authenticated using((conversation_id is null and not private_chat) or user_id=public.rt_subject(org_id));
grant execute on function public.rt_subject(uuid) to authenticated;
do $$ declare tbl text; begin
 foreach tbl in array array['rt_steps','rt_effects','rt_events','rt_artifacts','rt_approvals','rt_usage_ledger'] loop
  execute format('create policy rt_private_run on public.%I as restrictive for select to authenticated using(exists(select 1 from public.rt_runs r where r.org_id=%I.org_id and r.id=%I.run_id))',tbl,tbl,tbl);
 end loop;
end $$;
create policy rt_private_receipt on public.rt_receipts as restrictive for select to authenticated using(exists(select 1 from public.rt_effects e where e.org_id=rt_receipts.org_id and e.id=effect_id));
create policy rt_private_summary on public.rt_conversation_summaries as restrictive to authenticated,rt_worker using(exists(select 1 from public.chat_conversations c where c.id=conversation_id and c.organization_id=org_id and c.user_id=public.rt_subject(org_id)));
create policy rt_memory_scope on public.rt_memory_items as restrictive to authenticated,rt_worker using(
 scope='workspace' or (scope='user' and scope_id=public.rt_subject(org_id)) or
 (scope in ('agent','workflow') and exists(select 1 from public.rt_runs r where r.org_id=rt_memory_items.org_id and r.id=source_run and r.user_id=public.rt_subject(r.org_id))));
grant delete on public.rt_memory_items to rt_worker;

create function public.rt_claim_run(p_org uuid, p_worker text, p_target uuid) returns setof public.rt_runs
language plpgsql security invoker set search_path = '' as $$
declare
  candidate public.rt_runs;
  cap integer;
begin
  if not public.is_org_member(p_org) then return; end if;
  if p_worker is null or length(p_worker) = 0 then raise exception 'Worker identity required'; end if;
  -- READ COMMITTED takes a fresh snapshot for the count after serialization.
  -- A contending poll returns immediately so it can try another organization.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Run claims require READ COMMITTED';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_org::text, 2811)) then return; end if;
  cap := (public.ai_current_plan(p_org)).concurrent_jobs;
  if cap is null or (select count(*) from public.rt_runs
      where org_id = p_org and status = 'running' and lease_until > clock_timestamp()) >= cap then return; end if;

  select * into candidate from public.rt_runs
    where org_id = p_org and (p_target is null or id=p_target)
      and (not private_chat or (p_target is not null and user_id=public.rt_subject(p_org))) and (status = 'queued' or (status = 'running' and lease_until <= clock_timestamp()))
    order by created_at, id limit 1 for update skip locked;
  if not found then return; end if;
  if candidate.status = 'running' then
    perform public.rt_recover_dispatches(p_org, candidate.id);
  end if;
  return query update public.rt_runs set status = 'running', lease_owner = p_worker,
    heartbeat_at = clock_timestamp(), lease_until = clock_timestamp() + interval '45 seconds', attempt = attempt + 1
    where org_id = p_org and id = candidate.id returning *;
end;
$$;

revoke all on function public.rt_claim_run(uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rt_claim_run(uuid,text,uuid) to rt_worker;
create or replace function public.rt_claim_run(p_org uuid,p_worker text) returns setof public.rt_runs language sql security invoker set search_path='' as $$
 select * from public.rt_claim_run(p_org,p_worker,null)
$$;
create function public.rt_chat_jobs() returns table(org_id uuid,user_id uuid,id uuid) language sql security definer set search_path='' as $$
 select t.org_id,t.user_id,t.id from public.rt_chat_turns t join public.rt_runs r on (r.org_id,r.id)=(t.org_id,t.id)
 join public.rt_chat_flags f on f.org_id=t.org_id and f.enabled
 where r.status='queued' or (r.status='running' and r.lease_until<=clock_timestamp()) order by r.created_at limit 64
$$;
revoke all on function public.rt_chat_jobs() from public,anon,authenticated,rt_worker;
grant execute on function public.rt_chat_jobs() to service_role;

-- Publish a final frame and chat history atomically with the executor relinquishing its lease.
create function public.rt_chat_publish() returns trigger language plpgsql set search_path='' as $$
declare t public.rt_chat_turns; msg text; evidence text; item record; cards jsonb; saved text;
begin
 if new.conversation_id is null or new.status not in ('completed','partial','failed','blocked','waiting_reconnection','cancelled') or old.status=new.status then return null; end if;
 select * into t from public.rt_chat_turns where org_id=new.org_id and id=new.id;
 if not found then return null; end if;
 for item in select e.tool,e.toolkit,r.id,r.summary,r.provider_ref,r.created_at from public.rt_receipts r join public.rt_effects e on (e.org_id,e.id)=(r.org_id,r.effect_id)
   where e.org_id=t.org_id and e.run_id=t.id and e.status='succeeded' order by r.created_at,r.id loop
   insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','tool_result','receipt',
     jsonb_build_object('name',item.tool,'tool',item.tool,'toolkit',item.toolkit,'at',item.created_at,'successful',true,'preview',left(item.summary::text,1200))));
 end loop;
 for item in select * from public.rt_approvals where org_id=t.org_id and run_id=t.id and status='pending' and expires_at>now() and review is not null and length(review::text)<=16000 loop
   insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','tool_result','receipt',
     jsonb_build_object('name',item.review->>'tool','tool',item.review->>'tool','toolkit',item.review->>'toolkit','at',now(),'successful',false,'preview','Waiting for approval.',
     'approval',jsonb_build_object('token','rt:'||item.id||':'||item.action_hash,'arguments',item.review::text))));
 end loop;
 select string_agg(left(s.projection::text,12000),E'\n' order by s.finished_at,s.node_id) into evidence from public.rt_steps s
 where s.org_id=t.org_id and s.run_id=t.id and s.status='succeeded' and s.projection is not null
 and (s.kind in ('aggregate','select','filter','group','dedupe') or exists(select 1 from public.rt_effects e join public.rt_receipts r on (r.org_id,r.effect_id)=(e.org_id,e.id) where e.org_id=t.org_id and e.run_id=t.id and e.node_id=s.node_id and e.status='succeeded'));
 msg:=case when new.status='completed' then coalesce(t.answer,'Completed.')
 when new.status='blocked' and exists(select 1 from public.rt_approvals a where a.org_id=t.org_id and a.run_id=t.id and a.status='pending') then 'Waiting for approval.'
 when new.status='cancelled' then 'Cancelled.'
 when new.status='waiting_reconnection' then 'Waiting for reconnection.'
 else coalesce(t.answer,initcap(new.status)||'.') end;
 if new.verification->'failures' is not null and new.verification->'failures'<>'[]'::jsonb then
   msg:=msg||E'\n'||left((new.verification->'failures')::text,1600);
 end if;
 if new.status in ('completed','partial','failed','cancelled') then
   update public.rt_chat_turns set messages='[]',pending=null,diagnostics=null where org_id=t.org_id and id=t.id;
 end if;
 if evidence is not null then msg:=left(msg||E'\n'||evidence,19000); end if;
 insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','delta','text',msg)),
 (t.org_id,t.id,'chat','{"type":"done"}'::jsonb);
 select jsonb_agg(card order by sequence) into cards from (select distinct on (data->'receipt'->>'tool',data->'receipt'->>'at') id sequence,data->'receipt' card
 from public.rt_events where org_id=t.org_id and run_id=t.id and type='chat' and data->>'type'='tool_result'
 order by data->'receipt'->>'tool',data->'receipt'->>'at',id desc limit 12) selected;
 saved:=case when cards is null then msg else E'[agentos-message-v1]\n'||jsonb_build_object('text',msg,'apps','[]'::jsonb,'receipts',cards)::text end;
 if length(saved)>24000 then saved:=msg; end if;
 insert into public.chat_messages(conversation_id,request_id,role,content) values(t.conversation_id,t.request_id,'assistant',saved)
 on conflict(conversation_id,request_id,role) do update set content=excluded.content;
 update public.chat_conversations set updated_at=now(),pending_request=null,lease_until=null where organization_id=t.org_id and id=t.conversation_id and pending_request=t.request_id;
 return null;
end $$;
create trigger rt_chat_publish after update of status on public.rt_runs for each row execute function public.rt_chat_publish();
-- Preserve the existing conversation DELETE contract while retaining private append-only evidence.
create function public.rt_chat_detach() returns trigger language plpgsql security definer set search_path='' as $detach$
declare r record;
begin
 if not exists(select 1 from public.rt_chat_turns where org_id=old.organization_id and conversation_id=old.id) then return old; end if;
 if public.rt_subject(old.organization_id) is distinct from old.user_id then raise exception 'Conversation owner required'; end if;
 for r in select id,status from public.rt_runs where org_id=old.organization_id and conversation_id=old.id and private_chat for update loop
   delete from public.rt_chat_turns where org_id=old.organization_id and id=r.id;
   if r.status in ('queued','running','blocked','waiting_reconnection') then
     perform public.rt_recover_dispatches(old.organization_id,r.id);
     update public.rt_runs set status='cancelled',lease_until=null,lease_owner=null where org_id=old.organization_id and id=r.id;
   end if;
   update public.rt_runs set conversation_id=null where org_id=old.organization_id and id=r.id;
 end loop;
 delete from public.rt_conversation_summaries where org_id=old.organization_id and conversation_id=old.id;
 return old;
end $detach$;
revoke all on function public.rt_chat_detach() from public,anon,authenticated,service_role;
create trigger rt_chat_detach before delete on public.chat_conversations for each row execute function public.rt_chat_detach();
create function public.rt_chat_allowance(p_org uuid,p_run uuid,p_policy text,p_definition jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare t public.rt_chat_turns; reservation uuid;
begin
 select * into strict t from public.rt_chat_turns where org_id=p_org and id=p_run and user_id=public.rt_subject(p_org);
 insert into public.billing_credit_policies(id,definition) values(p_policy,p_definition) on conflict(id) do nothing;
 reservation:=public.ai_reserve_allowance(p_org,t.user_id,'chat_messages','rt-chat/'||p_run,1,(public.ai_current_plan(p_org)).chat_messages::bigint,public.rt_period(p_org),p_policy,false);
 perform public.ai_settle_allowance(reservation,1);
end $$;
revoke all on function public.rt_chat_allowance(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rt_chat_allowance(uuid,uuid,text,jsonb) to rt_worker;
commit;
