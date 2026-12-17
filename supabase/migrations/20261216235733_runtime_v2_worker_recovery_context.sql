begin;
alter table public.rt_chat_turns add column context_pending boolean not null default false;
create table public.rt_context_jobs (
 id uuid primary key, org_id uuid not null, source_run uuid not null,
 user_id uuid not null, agent_id uuid not null, conversation_id uuid not null,
 kind text not null check(kind in ('memory','summary')), context_bytes int not null check(context_bytes between 2048 and 128000),
 unique(org_id,id), unique(org_id,source_run,kind),
 foreign key(org_id,id) references public.rt_runs(org_id,id),
 foreign key(org_id,source_run) references public.rt_runs(org_id,id),
 foreign key(org_id,user_id) references public.organization_members(organization_id,user_id),
 foreign key(org_id,agent_id) references public.agents(organization_id,id),
 foreign key(org_id,conversation_id) references public.chat_conversations(organization_id,id) on delete cascade
);
alter table public.rt_context_jobs enable row level security;
revoke all on public.rt_context_jobs from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.rt_context_jobs to rt_worker;
create policy rt_context_owner on public.rt_context_jobs to rt_worker
 using(public.is_org_member(org_id) and public.rt_subject(org_id)=user_id)
 with check(public.is_org_member(org_id) and public.rt_subject(org_id)=user_id);
create function public.rt_context_jobs_pending() returns table(org_id uuid,user_id uuid,id uuid)
 language sql security definer set search_path='' as $$
 select j.org_id,j.user_id,j.id from public.rt_context_jobs j
 join public.rt_runs r on (r.org_id,r.id)=(j.org_id,j.id)
 join public.rt_runs s on (s.org_id,s.id)=(j.org_id,j.source_run)
 where s.status in ('completed','partial','blocked') and (r.status='queued' or (r.status='running' and r.lease_until<=clock_timestamp()))
 and not exists(select 1 from public.rt_chat_turns t join public.rt_runs foreground on (foreground.org_id,foreground.id)=(t.org_id,t.id) where t.org_id=j.org_id and foreground.status='queued')
 order by r.created_at,r.id limit 16
 $$;
revoke all on function public.rt_context_jobs_pending() from public,anon,authenticated,rt_worker;
grant execute on function public.rt_context_jobs_pending() to service_role;
commit;
