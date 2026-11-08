-- Durable conservative messaging budget. Service role only; no browser RPC bypass.
create table public.operational_message_reservations (
 id bigint generated always as identity primary key,
 organization_id uuid not null,
 actor_id uuid not null,
 created_at timestamptz not null default now()
);
create index on public.operational_message_reservations(organization_id, created_at);
alter table public.operational_message_reservations enable row level security;
create function public.reserve_operational_message(p_org uuid, p_actor uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(p_org::text, 771));
 if (select count(*) from operational_message_reservations where organization_id=p_org and created_at>now()-interval '24 hours') >= 10 then
  raise exception 'Operational messaging review required';
 end if;
 insert into operational_message_reservations(organization_id,actor_id) values(p_org,p_actor);
end $$;
revoke all on function public.reserve_operational_message(uuid,uuid) from public,anon,authenticated;
grant execute on function public.reserve_operational_message(uuid,uuid) to service_role;

-- Historical records and sent receipts are retained. Do not relabel completed/canceled jobs.
update public.campaign_deliveries set status='paused',approved_hash=null,
 error='Bulk email campaigns are no longer supported. Pending dispatch disabled.'
where status not in ('completed','cancelled');
update public.campaign_recipients set status='skipped',reason='Blocked by platform campaign policy'
where status in ('pending','reserved');
update public.ai_jobs set status='blocked',error='Bulk email campaigns are no longer supported. No pending campaign messages will be sent.',next_at=null
where status not in ('completed','cancelled','uncertain') and (
 id in (select id from public.campaign_deliveries) or
 objective ~* '(cold[[:space:]]+(email|outreach)|(bulk|mass)[[:space:]]+(email|mail|outreach)|(email|outreach)[[:space:]]+campaign|email every lead|all [0-9,]*[[:space:]]*contacts)'
);

-- Database backstop also stops older workers from acquiring a new outbound campaign action.
create function public.reject_campaign_execution() returns trigger language plpgsql as $$
begin
 if TG_TABLE_NAME='campaign_deliveries' then
  if TG_OP='INSERT' or new.status in ('checking','ready','running') or new.approved_hash is not null then
   raise exception 'Bulk email campaigns are not supported';
  end if;
 else
  if TG_OP='INSERT' or new.status in ('reserved','dispatched') then
   raise exception 'Campaign dispatch is disabled';
  end if;
 end if;
 return new;
end $$;
create trigger campaign_policy before insert or update on public.campaign_deliveries
for each row execute function public.reject_campaign_execution();
create trigger campaign_recipient_policy before insert or update on public.campaign_recipients
for each row execute function public.reject_campaign_execution();

create function public.reject_campaign_job_execution() returns trigger language plpgsql as $$
begin
 if new.status in ('queued','running','watching','waiting_approval') and (
  new.objective ~* '(cold[[:space:]]+(email|outreach)|(bulk|mass)[[:space:]]+(email|mail|outreach)|(email|outreach)[[:space:]]+campaign|email every lead)' or
  exists(select 1 from public.campaign_deliveries where id=coalesce(new.parent_id,new.id))
 ) then raise exception 'Bulk email campaigns are not supported'; end if;
 return new;
end $$;
create trigger job_intent_policy before insert or update on public.ai_jobs
for each row execute function public.reject_campaign_job_execution();
