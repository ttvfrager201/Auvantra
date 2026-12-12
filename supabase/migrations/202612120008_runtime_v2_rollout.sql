begin;
create table public.rt_rollout(org_id uuid primary key references public.organizations(id),chat boolean not null default false,automations boolean not null default false,shadow boolean not null default false,halted boolean not null default false,shadow_cap bigint not null default 0 check(shadow_cap>=0));
create table public.rt_rollout_audit(id bigint generated always as identity primary key,org_id uuid not null references public.organizations(id),operator text not null,previous jsonb,current_value jsonb not null,created_at timestamptz not null default now());
create table public.rt_execution_owners(org_id uuid not null,user_id uuid not null,execution_key text not null,engine text not null check(engine in ('legacy','runtime')),created_at timestamptz not null default now(),primary key(org_id,user_id,execution_key),foreign key(org_id,user_id) references public.organization_members(organization_id,user_id));
create table public.rt_external_writes(org_id uuid not null,user_id uuid not null,execution_key text not null,operation_key text not null,status text not null default 'unknown' check(status in ('unknown','succeeded','not_applied')),created_at timestamptz not null default now(),primary key(org_id,user_id,execution_key,operation_key),foreign key(org_id,user_id,execution_key) references public.rt_execution_owners(org_id,user_id,execution_key));
create table public.rt_evaluations(org_id uuid not null,run_id uuid not null,mode text not null check(mode in ('shadow','eval')),valid boolean,capabilities text[] not null default '{}',estimated_micros bigint,comparison text check(comparison in ('match','different','validated','invalid','budget','unavailable')),created_at timestamptz not null default now(),primary key(org_id,run_id),foreign key(org_id,run_id) references public.rt_runs(org_id,id));
alter table public.rt_spend_attempts add column sponsored boolean not null default false;
alter table public.rt_runs add column migration_key text,add column first_stream_at timestamptz;
do $$ declare t text;begin
 foreach t in array array['rt_rollout','rt_rollout_audit','rt_execution_owners','rt_external_writes','rt_evaluations'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
 execute format('create policy rt_member on public.%I to rt_worker using(public.is_org_member(org_id)) with check(public.is_org_member(org_id))',t);
 end loop;
end $$;
grant select on public.rt_rollout to authenticated,rt_worker;
create policy rt_flag on public.rt_rollout for select to authenticated using(public.is_org_member(org_id));
grant select,insert,update(valid,capabilities,estimated_micros,comparison) on public.rt_evaluations to rt_worker;
grant select on public.rt_execution_owners to rt_worker;
create policy rt_owner_visible on public.rt_execution_owners as restrictive to rt_worker using(user_id=public.rt_subject(org_id));
create policy rt_evaluation_owner on public.rt_evaluations as restrictive to rt_worker using(exists(select 1 from public.rt_runs r where (r.org_id,r.id)=(rt_evaluations.org_id,run_id) and r.user_id=public.rt_subject(r.org_id)));
create function public.rt_record_rollout() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.rt_rollout_audit(org_id,operator,previous,current_value) values(coalesce(new.org_id,old.org_id),session_user,to_jsonb(old),coalesce(to_jsonb(new),'null'::jsonb));
 return new;
end $$;
create trigger rt_chat_configuration after insert or update or delete on public.rt_chat_flags for each row execute function public.rt_record_rollout();
create trigger rt_automation_configuration after insert or update or delete on public.rt_automation_flags for each row execute function public.rt_record_rollout();
create trigger rt_rollout_changed after insert or update on public.rt_rollout for each row execute function public.rt_record_rollout();
create trigger rt_rollout_history before update or delete on public.rt_rollout_audit for each row execute function public.rt_reject_mutation();
create trigger rt_rollout_no_delete before delete on public.rt_rollout for each row execute function public.rt_reject_mutation();
create trigger rt_owner_fixed before update or delete on public.rt_execution_owners for each row execute function public.rt_reject_mutation();
-- Holding the org lock through commit orders admission against the emergency stop.
create function public.rt_rollout_lock() returns trigger language plpgsql set search_path='' as $$
begin perform pg_advisory_xact_lock(hashtextextended(new.org_id::text,617));return new;end $$;
create trigger rt_rollout_lock before insert or update on public.rt_rollout for each row execute function public.rt_rollout_lock();
create function public.rt_admission(o uuid,k text,requested text,operation text default null) returns text language plpgsql security definer set search_path='' as $$
declare u uuid:=public.rt_subject(o); owner_engine text; begin
 if u is null or requested not in ('runtime','legacy') or length(k)<>64 or (operation is not null and length(operation)<>64) then raise exception 'Invalid execution admission';end if;
 perform pg_advisory_xact_lock(hashtextextended(o::text,617));
 if exists(select 1 from public.rt_rollout where org_id=o and halted) then raise exception 'Execution paused';end if;
 insert into public.rt_execution_owners(org_id,user_id,execution_key,engine) values(o,u,k,requested) on conflict do nothing;
 select engine into strict owner_engine from public.rt_execution_owners where org_id=o and user_id=u and execution_key=k;
 if operation is not null then
 if owner_engine<>requested then raise exception 'Execution belongs to another engine';end if;
 insert into public.rt_external_writes(org_id,user_id,execution_key,operation_key) values(o,u,k,operation) on conflict(org_id,user_id,execution_key,operation_key) do update set status='unknown' where rt_external_writes.status='not_applied';
 if not found then raise exception 'Write already admitted; inspect its receipt';end if;
 end if;
 return owner_engine;end $$;
create role rt_rollout_operator nologin;
grant usage on schema public to rt_rollout_operator;
grant select,insert,update on public.rt_rollout to rt_rollout_operator;
create policy rt_operator on public.rt_rollout to rt_rollout_operator using(true) with check(true);
create table public.rt_write_reconciliations(id bigint generated always as identity primary key,org_id uuid not null,user_id uuid not null,execution_key text not null,operation_key text not null,evidence_hash text not null check(length(evidence_hash)=64),outcome text not null,operator text not null,created_at timestamptz not null default now(),foreign key(org_id,user_id,execution_key,operation_key) references public.rt_external_writes(org_id,user_id,execution_key,operation_key));
alter table public.rt_write_reconciliations enable row level security;
revoke all on public.rt_write_reconciliations from public,anon,authenticated,service_role;
create policy rt_member on public.rt_write_reconciliations to rt_worker using(public.is_org_member(org_id) and user_id=public.rt_subject(org_id));
create trigger rt_fixed before update or delete on public.rt_write_reconciliations for each row execute function public.rt_reject_mutation();
create function public.rt_reconcile_write(o uuid,u uuid,k text,op text,outcome text,evidence text) returns void language plpgsql security definer set search_path='' as $$
begin
 if outcome not in ('succeeded','not_applied') then raise exception 'Verified outcome required';end if;
 update public.rt_external_writes set status=outcome where (org_id,user_id,execution_key,operation_key)=(o,u,k,op) and status='unknown';
 if not found then raise exception 'No uncertain write';end if;
 insert into public.rt_write_reconciliations(org_id,user_id,execution_key,operation_key,evidence_hash,outcome,operator) values(o,u,k,op,evidence,outcome,session_user);
end $$;
revoke all on function public.rt_reconcile_write(uuid,uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rt_reconcile_write(uuid,uuid,text,text,text,text) to rt_rollout_operator;
create function public.rt_confirm_write(o uuid,k text,op text,e text) returns void language sql security definer set search_path='' as $$
 update public.rt_external_writes w set status='succeeded' from public.rt_execution_owners x where (w.org_id,w.user_id,w.execution_key)=(x.org_id,x.user_id,x.execution_key) and w.org_id=o and w.user_id=public.rt_subject(o) and w.execution_key=k and w.operation_key=op and x.engine=e
$$;
revoke all on function public.rt_admission(uuid,text,text,text),public.rt_confirm_write(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rt_admission(uuid,text,text,text),public.rt_confirm_write(uuid,text,text,text) to rt_worker;
-- Select the engine and persist its first admission in one transaction with flag changes.
create function public.rt_choose_engine(o uuid,k text,fallback text,channel text) returns text language plpgsql security invoker set search_path='' as $$
declare preferred boolean;begin
 perform pg_advisory_xact_lock(hashtextextended(o::text,617));
 select case channel when 'chat' then chat when 'automation' then automations end into preferred from public.rt_rollout where org_id=o;
 return public.rt_admission(o,k,case when preferred is null then fallback when preferred then 'runtime' else 'legacy' end);
end $$;
revoke all on function public.rt_choose_engine(uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rt_choose_engine(uuid,text,text,text) to rt_worker;
-- Sponsored attempts are model-only. The bound and the spend row commit under the same org budget lock.
create function public.rt_guard_sponsored() returns trigger language plpgsql security definer set search_path='' as $$
declare f public.rt_rollout; spent bigint;begin
 new.sponsored:=exists(select 1 from public.rt_evaluations where org_id=new.org_id and run_id=new.run_id);
 if not new.sponsored then return new;end if;
 select * into f from public.rt_rollout where org_id=new.org_id for share;
 if not found or f.halted or not f.shadow or new.kind<>'model' then raise exception 'Sponsored generation disabled';end if;
 select coalesce(sum(coalesce(a.actual_micros,a.upper_micros)),0) into spent from public.rt_spend_attempts a join public.rt_evaluations v using(org_id,run_id) where a.org_id=new.org_id and a.period_start=new.period_start;
 if new.upper_micros>f.shadow_cap-spent then raise exception 'USAGE_LIMIT_REACHED';end if;
 new.reserved_credits:=0;return new;end $$;
create trigger rt_sponsored_reservation before insert on public.rt_spend_attempts for each row execute function public.rt_guard_sponsored();
alter function public.rt_credit(uuid,uuid,bigint) rename to rt_customer_credit;
revoke all on function public.rt_customer_credit(uuid,uuid,bigint) from public,anon,authenticated,service_role,rt_worker;
create function public.rt_credit(p_org uuid,p_attempt uuid,p_actual bigint) returns void language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.rt_spend_attempts a join public.rt_evaluations e using(org_id,run_id) where a.org_id=p_org and a.id=p_attempt) then return;end if;
 perform public.rt_customer_credit(p_org,p_attempt,p_actual);end $$;
revoke all on function public.rt_credit(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.rt_credit(uuid,uuid,bigint) to rt_worker;
create function public.rt_protect_evaluation() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from public.rt_evaluations where org_id=new.org_id and run_id=new.run_id) then
 if tg_table_name='rt_effects' then raise exception 'Evaluation cannot execute business effects';
 elsif tg_table_name='rt_usage_ledger' then new.credits:=0;
 else new.outcome:=new.outcome-'answer';end if;
 end if;return new;end $$;
create trigger rt_eval_observation before update of outcome on public.rt_spend_attempts for each row execute function public.rt_protect_evaluation();
create trigger rt_eval_ledger before insert on public.rt_usage_ledger for each row execute function public.rt_protect_evaluation();
create trigger rt_eval_effect before insert on public.rt_effects for each row execute function public.rt_protect_evaluation();
create table public.rt_bound_grants(org_id uuid not null,version_id uuid not null,node_id text not null,reviewer uuid not null,allowed text[] not null,action_limit int not null check(action_limit between 1 and 100),expires_at timestamptz not null,primary key(org_id,version_id,node_id),foreign key(org_id,version_id) references public.rt_workflow_reviews(org_id,version_id),foreign key(org_id,reviewer) references public.organization_members(organization_id,user_id));
create table public.rt_bound_uses(org_id uuid not null,effect_id uuid not null,version_id uuid not null,node_id text not null,action_hash text not null,primary key(org_id,effect_id),foreign key(org_id,effect_id) references public.rt_effects(org_id,id),foreign key(org_id,version_id,node_id) references public.rt_bound_grants(org_id,version_id,node_id));
alter table public.rt_bound_grants enable row level security;
alter table public.rt_bound_uses enable row level security;
revoke all on public.rt_bound_grants,public.rt_bound_uses from public,anon,authenticated,service_role;
grant select,insert on public.rt_bound_grants,public.rt_bound_uses to rt_worker;
create policy rt_owner on public.rt_bound_grants to rt_worker using(public.is_org_member(org_id) and reviewer=public.rt_subject(org_id));
create policy rt_owner on public.rt_bound_uses to rt_worker using(public.is_org_member(org_id) and exists(select 1 from public.rt_bound_grants g where (g.org_id,g.version_id,g.node_id)=(rt_bound_uses.org_id,rt_bound_uses.version_id,rt_bound_uses.node_id)));
create trigger rt_fixed before update or delete on public.rt_bound_grants for each row execute function public.rt_reject_mutation();
create trigger rt_fixed before update or delete on public.rt_bound_uses for each row execute function public.rt_reject_mutation();
alter table public.rt_trigger_events add column held boolean not null default false;
create index rt_held_events on public.rt_trigger_events(org_id,created_at) where held;
create or replace function public.rt_automation_jobs() returns table(org_id uuid,user_id uuid,id uuid,kind text) language sql security definer set search_path='' as $$
 select j.org_id,j.owner_id,j.id,j.kind from (
 select w.org_id,w.owner_id,t.id,'schedule'::text kind,t.next_fire_at due from public.rt_workflows w join public.rt_triggers t on (t.org_id,t.workflow_version_id)=(w.org_id,w.current_version)
 where w.lifecycle='active' and t.next_fire_at<=clock_timestamp()
 union all select w.org_id,w.owner_id,e.id,'held-event',e.created_at from public.rt_trigger_events e
 join public.rt_triggers t on (t.org_id,t.id)=(e.org_id,e.trigger_id)
 join public.rt_workflows w on (w.org_id,w.current_version)=(t.org_id,t.workflow_version_id)
 join public.rt_rollout f on f.org_id=w.org_id and f.automations and not f.halted
 where e.held and w.lifecycle='active'
 union all select r.org_id,r.user_id,r.id,'run',r.created_at from public.rt_runs r where r.workflow_version_id is not null and (r.status='queued' or (r.status='running' and r.lease_until<=clock_timestamp()))
 ) j join lateral (select 1 from public.rt_automation_flags f where f.org_id=j.org_id and f.enabled) f on true
 order by row_number() over(partition by j.kind,j.org_id order by due,j.id),due,j.id limit 128
$$;
-- Operator metrics expose aggregate counts without granting access to messages or tool payloads.
create role rt_observer nologin;
grant usage on schema public to rt_observer;
create function public.rt_operational_report() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('window','24h','byClass',(select coalesce(jsonb_agg(to_jsonb(m)),'[]'::jsonb) from (
 with samples as(select r.*,coalesce(e.mode,r.tier,r.kind) class,terminal.finished from public.rt_runs r left join public.rt_evaluations e on (e.org_id,e.run_id)=(r.org_id,r.id)
 left join lateral(select max(created_at) finished from public.rt_events where org_id=r.org_id and run_id=r.id) terminal on true where r.created_at>=now()-interval '24 hours'),
 usage as(select a.org_id,a.run_id,count(*) filter(where a.kind='model') models,count(*) filter(where a.kind='tool') tools,sum(a.actual_micros) known,count(*) filter(where a.actual_micros is null) unknown,sum(a.upper_micros) filter(where a.actual_micros is null) held from public.rt_spend_attempts a where a.state in ('observed','dispatched') group by 1,2)
 select class,count(*) requests,avg((s.status='completed')::int) completion_rate,avg((s.status='failed')::int) failure_rate,count(*) filter(where s.status='partial') partial,
 sum(coalesce(models,0)) model_calls,sum(coalesce(tools,0)) tool_calls,percentile_cont(0.5) within group(order by finished-s.created_at) filter(where s.status in ('completed','failed','partial','cancelled')) median_duration,
 percentile_cont(0.95) within group(order by finished-created_at) filter(where s.status in ('completed','failed','partial','cancelled')) p95_duration,
 percentile_cont(0.95) within group(order by first_stream_at-created_at) p95_first_stream,
 count(*) filter(where s.status='queued') queued,sum(greatest(s.attempt-1,0)) reclaims,sum(known) known_cost_micros,sum(unknown) unknown_cost_attempts,sum(held) held_micros
 from samples s left join usage u on (u.org_id,u.run_id)=(s.org_id,s.id) group by class
 ) m),'backlog',(select to_jsonb(b) from (select (select count(*) from public.rt_trigger_events where held) held_deliveries,(select count(*) from public.rt_external_writes where status='unknown') unconfirmed_writes,(select count(*) from public.rt_spend_attempts where state in ('dispatched','observed') and actual_micros is null) unknown_charges,(select count(*) from public.rt_runs where status='queued') queue_depth,(select count(*) from public.rt_runs where status='running' and lease_until<now()) expired_leases,(select count(*) from (select org_id,run_id,account_id,tool,args_hash from public.rt_effects where effect='write' and status='succeeded' group by 1,2,3,4,5 having count(*)>1) d) duplicate_write_candidates) b))
$$;
revoke all on function public.rt_operational_report() from public,anon,authenticated,service_role,rt_worker;
grant execute on function public.rt_operational_report() to rt_observer;

-- Discard only reservations that provably never dispatched. Retain all unknown provider charges.
create function public.rt_reap_shadow() returns void language plpgsql security definer set search_path='' as $$
declare dead record; begin
 for dead in select r.org_id,r.id from public.rt_runs r join public.rt_evaluations e on (e.org_id,e.run_id)=(r.org_id,r.id)
 where e.mode='shadow' and ((r.status='running' and r.lease_until<=now()) or (r.status='queued' and r.created_at<now()-interval '2 minutes'))
 order by r.created_at limit 50 for update of r skip locked loop
 update public.rt_spend_attempts set state='released',actual_micros=0 where org_id=dead.org_id and run_id=dead.id and sponsored and state='reserved';
 update public.rt_evaluations set comparison='unavailable' where org_id=dead.org_id and run_id=dead.id;
 update public.rt_runs set status='partial',lease_owner=null,lease_until=null where org_id=dead.org_id and id=dead.id;
 end loop;
end $$;
revoke all on function public.rt_reap_shadow() from public,anon,authenticated,rt_worker;
grant execute on function public.rt_reap_shadow() to service_role;
commit;
