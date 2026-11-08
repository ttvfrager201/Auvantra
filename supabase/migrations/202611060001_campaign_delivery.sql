begin;
create table public.campaign_deliveries (
 id uuid primary key references public.ai_jobs(id), organization_id uuid not null references public.organizations(id),
 user_id uuid not null references auth.users(id), employee_id uuid not null,
 source_hash text not null, source jsonb not null, setup jsonb, transport jsonb,
 status text not null default 'not_configured' check(status in ('not_configured','checking','ready','running','paused','cancelled','completed','requires_attention')),
 checks jsonb not null default '{}', observation jsonb not null default '{}', manifest_hash text, approved_hash text, approved_until timestamptz,
 revision integer not null default 0, suppression_revision bigint not null default 0,
 lease_token uuid,lease_until timestamptz,available_at timestamptz not null default now(),error text,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(organization_id,user_id,source_hash)
);
create table public.campaign_recipients (
 campaign_id uuid not null references public.campaign_deliveries(id),row integer not null,
 organization_id uuid not null,user_id uuid not null,recipient text not null,business text not null,subject text not null,body text not null,
 eligible boolean not null default true, exclusion_reason text, status text not null check(status in ('pending','excluded','reserved','dispatched','verifying','sent','failed','skipped','uncertain')),
 reason text,message_id text,receipt jsonb,attempts integer not null default 0,dispatch_token uuid,dispatched_at timestamptz,sent_at timestamptz,
 primary key(campaign_id,row)
);
create table public.campaign_suppressions (
 organization_id uuid not null references public.organizations(id),recipient text not null,reason text not null,created_at timestamptz not null default now(),primary key(organization_id,recipient)
);
create table public.campaign_contact_reservations (
 organization_id uuid not null,recipient text not null,campaign_id uuid not null references public.campaign_deliveries(id),row integer not null,
 status text not null default 'reserved',created_at timestamptz not null default now(),primary key(organization_id,recipient)
);
create table public.campaign_approvals(id uuid primary key default gen_random_uuid(),campaign_id uuid not null references public.campaign_deliveries(id),actor uuid not null,manifest_hash text not null,created_at timestamptz not null default now());
alter table public.campaign_approvals enable row level security;
grant all on public.campaign_approvals to service_role;
create table public.campaign_sender_slots(sender_key text primary key,next_at timestamptz not null default now());
create index campaign_queue on public.campaign_deliveries(status,available_at);
create index campaign_dispatches on public.campaign_recipients(dispatched_at);
do $$ declare t text; begin
 foreach t in array array['campaign_deliveries','campaign_recipients'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('create policy campaign_owner_read on public.%I for select to authenticated using (user_id=auth.uid() and public.is_org_owner(organization_id))',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;
alter table public.campaign_suppressions enable row level security;
alter table public.campaign_contact_reservations enable row level security;
alter table public.campaign_sender_slots enable row level security;
grant all on public.campaign_suppressions,public.campaign_contact_reservations,public.campaign_sender_slots to service_role;

create function public.campaign_hash(p_id uuid) returns text language sql stable set search_path='' as $$
 select encode(sha256(convert_to(jsonb_build_object('source',c.source_hash,'setup',c.setup-'suppressionEmails'-'contactedEmails','transport',c.transport,
 'items',(select jsonb_agg(jsonb_build_object('row',r.row,'recipient',r.recipient,'subject',r.subject,'body',r.body,'eligible',r.eligible,'reason',r.exclusion_reason) order by r.row) from public.campaign_recipients r where r.campaign_id=c.id))::text,'UTF8')),'hex')
 from public.campaign_deliveries c where c.id=p_id
$$;
create function public.campaign_suppress(p_org uuid,p_email text,p_reason text) returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.campaign_suppressions(organization_id,recipient,reason) values(p_org,lower(trim(p_email)),left(p_reason,100)) on conflict do nothing;
 if not found then return; end if;
 update public.campaign_deliveries set suppression_revision=suppression_revision+1,approved_hash=null,
 status=case when status in ('ready','running') then 'requires_attention' else status end,error='The unsubscribe list changed. Review the remaining batch again.'
 where organization_id=p_org and status not in ('completed','cancelled');
 update public.campaign_recipients set status='skipped',reason=p_reason where organization_id=p_org and recipient=lower(trim(p_email)) and status in ('pending','reserved');
end $$;

create function public.campaign_command(p_op text,p_id uuid,p_org uuid,p_actor uuid,p_payload jsonb default '{}',p_token uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.campaign_deliveries;j public.ai_jobs;r public.campaign_recipients;item jsonb;h text;used integer;changed integer;slot timestamptz;email text;
begin
 if p_op='create' then
  select * into j from public.ai_jobs where id=p_id and organization_id=p_org and user_id=p_actor for update;
  if not found then raise exception 'Campaign source job not found'; end if;
  if j.status='cancelled' then raise exception 'This source job is cancelled. Create a new campaign'; end if;
  if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor and role='owner') then raise exception 'Campaign access denied'; end if;
  if jsonb_array_length(p_payload->'records') not between 1 and 10000 or octet_length(p_payload::text)>12000000 then raise exception 'Campaign source exceeds its bounded record budget'; end if;
  insert into public.campaign_deliveries(id,organization_id,user_id,employee_id,source_hash,source,checks) values(p_id,p_org,p_actor,j.employee_id,p_payload->>'sourceHash',p_payload->'records',coalesce(p_payload->'checks','{}'::jsonb)) on conflict(id) do nothing;
 end if;
 select * into c from public.campaign_deliveries where id=p_id and organization_id=p_org and user_id=p_actor for update;
 if not found then raise exception 'Campaign not found'; end if;
 if p_op in ('accepted','sent','unknown','rejected','verify_retry') then
  select * into r from public.campaign_recipients where campaign_id=p_id and row=(p_payload->>'row')::integer for update;
  if r.row is null or p_token is null or r.dispatch_token is distinct from p_token or r.status not in ('dispatched','verifying','uncertain') then raise exception 'Campaign receipt does not match the reserved operation'; end if;
 else
  if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor and role='owner') then raise exception 'Campaign access denied'; end if;
  if p_op in ('progress','ready','dispatch','attention','skip','wait_capacity') and (p_token is null or c.lease_token is distinct from p_token or c.lease_until is null or c.lease_until<=now()) then raise exception 'Campaign lease is no longer active'; end if;
 end if;
 if p_op in ('configure','check','approve','resume') and exists(select 1 from public.ai_jobs where id=p_id and status='cancelled') then raise exception 'The source job has been cancelled'; end if;
 if p_op='create' then
  if c.source_hash<>p_payload->>'sourceHash' then raise exception 'Campaign source changed. Prepare a new reviewed campaign'; end if;
 elsif p_op='configure' then
  if c.status in ('running','cancelled','completed') or exists(select 1 from public.campaign_recipients where campaign_id=p_id and status in ('dispatched','verifying','sent','uncertain')) then raise exception 'Pause before editing; started campaign contents cannot be replaced'; end if;
  if not exists(select 1 from jsonb_array_elements((select definition->'accounts' from public.ai_jobs where id=p_id)) a where a->>'accountId'=p_payload#>>'{setup,accountId}' and a->>'toolkit'=p_payload#>>'{setup,toolkit}') then raise exception 'Sender is outside the authorized job accounts'; end if;
  if (p_payload#>>'{setup,dailyCap}')::integer not between 1 and 100 or (p_payload#>>'{setup,spacingSeconds}')::integer<60 then raise exception 'Sending schedule exceeds the platform low-volume limit'; end if;
  delete from public.campaign_recipients where campaign_id=p_id;
  for item in select * from jsonb_array_elements(p_payload->'recipients') loop
   email=lower(item->>'recipient');
   insert into public.campaign_recipients(campaign_id,row,organization_id,user_id,recipient,business,subject,body,status,reason)
    values(p_id,(item->>'row')::integer,p_org,p_actor,email,item->>'business',item->>'subject',item->>'body',item->>'status',item->>'reason');
  end loop;
  for item in select * from jsonb_array_elements(p_payload#>'{setup,suppressionEmails}') loop
   perform public.campaign_suppress(p_org,item#>>'{}','imported_unsubscribe');
  end loop;
  update public.campaign_recipients x set status='excluded',reason='suppressed' where campaign_id=p_id and status='pending' and exists(select 1 from public.campaign_suppressions s where s.organization_id=p_org and s.recipient=x.recipient);
  update public.campaign_recipients x set status='excluded',reason='previously_contacted' where campaign_id=p_id and status='pending' and exists(select 1 from public.campaign_contact_reservations s where s.organization_id=p_org and s.recipient=x.recipient and s.campaign_id<>p_id);
  update public.campaign_recipients set eligible=(status='pending'),exclusion_reason=reason where campaign_id=p_id;
  update public.campaign_recipients set status='excluded',eligible=false,exclusion_reason='previously_contacted',reason='previously_contacted' where campaign_id=p_id and recipient in (select lower(value#>>'{}') from jsonb_array_elements(p_payload#>'{setup,contactedEmails}'));
  c.setup=p_payload->'setup';c.transport=null;c.observation='{}';c.checks=p_payload->'checks';c.status='checking';c.approved_hash=null;c.manifest_hash=null;c.revision=c.revision+1;c.error=null;c.lease_token=null;c.lease_until=null;
 elsif p_op='check' then
  if c.setup is null or c.status in ('running','cancelled','completed') then raise exception 'Pause delivery and complete sender setup first'; end if;
  c.status='checking';c.transport=null;c.observation='{}';c.approved_hash=null;c.checks=p_payload->'checks';c.error=null;c.lease_token=null;c.lease_until=null;
 elsif p_op='progress' then
  c.transport=coalesce(p_payload->'transport',c.transport);c.observation=p_payload->'observation';c.checks=p_payload->'checks';c.lease_token=null;c.lease_until=null;
 elsif p_op='wait_capacity' then
  if c.approved_hash is distinct from c.manifest_hash then raise exception 'Exact campaign approval is required'; end if;
  c.transport=p_payload->'transport';c.observation=p_payload->'observation';c.checks=p_payload->'checks';c.status='running';c.available_at=now()+interval '1 hour';c.error='Waiting for the rolling daily sending allowance. No messages will send until capacity is available.';c.lease_token=null;c.lease_until=null;
 elsif p_op='ready' then
  c.transport=p_payload->'transport';c.observation=p_payload->'observation';c.checks=p_payload->'checks';
  if exists(select 1 from jsonb_each(c.checks) q where q.value->>'status'<>'verified') or (select count(*) from jsonb_each(c.checks))<5 then raise exception 'Campaign checks have not passed'; end if;
  update public.campaign_deliveries set transport=c.transport where id=p_id;
  c.manifest_hash=public.campaign_hash(p_id);c.status=case when c.approved_hash=c.manifest_hash and c.approved_until>now() then 'running' else 'ready' end;
  if c.status='ready' then c.approved_hash=null;end if;c.error=null;c.lease_token=null;c.lease_until=null;
 elsif p_op='approve' then
  if c.status<>'ready' or c.manifest_hash is distinct from p_payload->>'expectedHash' or c.manifest_hash is distinct from public.campaign_hash(p_id) then raise exception 'The exact batch changed. Review it again'; end if;
  if coalesce((c.observation->>'checkedAt')::timestamptz,'-infinity')<now()-interval '15 minutes' then raise exception 'Sender checks expired. Run readiness checks again'; end if;
  if exists(select 1 from jsonb_each(c.checks) q where q.value->>'status'<>'verified') then raise exception 'Campaign readiness is incomplete'; end if;
  if not exists(select 1 from public.campaign_recipients where campaign_id=p_id and status='pending') then raise exception 'No eligible recipients remain'; end if;
  insert into public.campaign_approvals(campaign_id,actor,manifest_hash) values(p_id,p_actor,c.manifest_hash);
  c.approved_hash=c.manifest_hash;c.approved_until=now()+interval '60 days';c.status='running';c.error=null;
 elsif p_op='edit' then
  if c.status not in ('ready','paused','requires_attention') or c.manifest_hash is distinct from p_payload->>'expectedHash' then raise exception 'Pause and refresh the exact batch before editing'; end if;
  update public.campaign_recipients set subject=p_payload->>'subject',body=p_payload->>'body' where campaign_id=p_id and row=(p_payload->>'row')::integer and status='pending';
  get diagnostics changed=row_count;if changed<>1 then raise exception 'This recipient cannot be edited'; end if;
  c.approved_hash=null;c.manifest_hash=public.campaign_hash(p_id);c.status='ready';c.revision=c.revision+1;
 elsif p_op='pause' then
  if c.status not in ('running','checking','ready','requires_attention') then raise exception 'This delivery cannot be paused'; end if;
  c.status='paused';c.lease_token=null;c.lease_until=null;
  update public.campaign_recipients set status='pending' where campaign_id=p_id and status='reserved';
 elsif p_op='resume' then
  if c.status<>'paused' then raise exception 'Only paused deliveries can resume'; end if;
  c.status=case when c.approved_hash=c.manifest_hash and c.approved_until>now() then 'running' else 'ready' end;
 elsif p_op='cancel' then
  c.status='cancelled';c.approved_hash=null;
  update public.campaign_recipients set status='skipped',reason='campaign_cancelled' where campaign_id=p_id and status in ('pending','reserved');
  delete from public.campaign_contact_reservations x where campaign_id=p_id and status='reserved' and not exists(select 1 from public.campaign_recipients receipt_row where receipt_row.campaign_id=p_id and receipt_row.row=x.row and receipt_row.dispatched_at is not null);
 elsif p_op='attention' then
  c.status='requires_attention';c.error=p_payload->>'message';c.checks=p_payload->'checks';c.approved_hash=null;c.lease_token=null;c.lease_until=null;
  update public.campaign_recipients set status='pending' where campaign_id=p_id and status='reserved';
 elsif p_op='skip' then
  update public.campaign_recipients set status='skipped',reason=p_payload->>'reason' where campaign_id=p_id and row=(p_payload->>'row')::integer and status='reserved';
  c.lease_token=null;c.lease_until=null;
 elsif p_op='dispatch' then
  select * into r from public.campaign_recipients where campaign_id=p_id and row=(p_payload->>'row')::integer for update;
  if c.status<>'running' or c.approved_hash is distinct from c.manifest_hash or (c.approved_until is null or c.approved_until<=now()) or c.manifest_hash is distinct from public.campaign_hash(p_id) or r.row is null or r.status<>'reserved' then raise exception 'Exact campaign approval is required before sending'; end if;
  if coalesce((c.observation->>'checkedAt')::timestamptz,'-infinity')<now()-interval '15 minutes' then raise exception 'Sender activity must be checked again'; end if;
  if exists(select 1 from public.campaign_suppressions where organization_id=p_org and recipient=r.recipient) then
   update public.campaign_recipients set status='skipped',reason='unsubscribed' where campaign_id=p_id and row=r.row;
   c.lease_token=null;c.lease_until=null;
  else
   perform pg_advisory_xact_lock(hashtextextended(c.transport->>'senderKey',0));
   insert into public.campaign_sender_slots(sender_key) values(c.transport->>'senderKey') on conflict do nothing;
   select next_at into slot from public.campaign_sender_slots where sender_key=c.transport->>'senderKey' for update;
   select count(*) into used from public.campaign_recipients r2 join public.campaign_deliveries c2 on c2.id=r2.campaign_id
    where c2.transport->>'senderKey'=c.transport->>'senderKey' and r2.dispatched_at>now()-interval '24 hours'
    and (r2.dispatched_at>(c.observation->>'checkedAt')::timestamptz or r2.status in ('dispatched','verifying','uncertain'));
   if slot>now() or used+coalesce((c.observation->>'observed')::integer,100000)>=(c.setup->>'dailyCap')::integer then
    c.available_at=greatest(slot,now()+interval '5 minutes');
    update public.campaign_recipients set status='pending' where campaign_id=p_id and row=r.row;
    c.lease_token=null;c.lease_until=null;
   else
    insert into public.campaign_contact_reservations(organization_id,recipient,campaign_id,row) values(p_org,r.recipient,p_id,r.row) on conflict do nothing;
    if not exists(select 1 from public.campaign_contact_reservations where organization_id=p_org and recipient=r.recipient and campaign_id=p_id and row=r.row and status='reserved') then
     update public.campaign_recipients set status='skipped',reason='previous_campaign_or_unknown_delivery' where campaign_id=p_id and row=r.row;c.lease_token=null;c.lease_until=null;
    else
     update public.campaign_recipients set status='dispatched',dispatch_token=p_token,dispatched_at=now(),attempts=attempts+1 where campaign_id=p_id and row=r.row;
     update public.campaign_contact_reservations set status='dispatched' where organization_id=p_org and recipient=r.recipient;
     update public.campaign_sender_slots set next_at=now()+make_interval(secs=>(c.setup->>'spacingSeconds')::integer) where sender_key=c.transport->>'senderKey';
    end if;
   end if;
  end if;
 elsif p_op='accepted' then
  if coalesce(p_payload->>'messageId','')='' then raise exception 'Provider message identity is required'; end if;
  update public.campaign_recipients set status='verifying',message_id=p_payload->>'messageId',receipt=p_payload->'receipt' where campaign_id=p_id and row=r.row;
  c.lease_token=null;c.lease_until=null;
 elsif p_op='sent' then
  if r.message_id is null or not coalesce((p_payload->>'verified')::boolean,false) then raise exception 'Verified sent-message evidence is required'; end if;
  update public.campaign_recipients set status='sent',sent_at=now(),receipt=p_payload->'receipt',reason=null where campaign_id=p_id and row=r.row;
  update public.campaign_contact_reservations set status='sent' where organization_id=p_org and recipient=r.recipient;
  c.lease_token=null;c.lease_until=null;
 elsif p_op='verify_retry' then
  if r.attempts>=5 then
   update public.campaign_recipients set status='uncertain',reason='Sent status could not be verified' where campaign_id=p_id and row=r.row;c.status=case when c.status='cancelled' then c.status else 'requires_attention' end;c.error='A message outcome needs attention. It will not be sent again.';c.approved_hash=null;
  else update public.campaign_recipients set attempts=attempts+1 where campaign_id=p_id and row=r.row;c.available_at=now()+interval '1 minute';end if;
  c.lease_token=null;c.lease_until=null;
 elsif p_op='unknown' then
  update public.campaign_recipients set status='uncertain',reason='Provider outcome unknown; no automatic resend',receipt=p_payload->'receipt' where campaign_id=p_id and row=r.row;
  c.status=case when c.status='cancelled' then c.status else 'requires_attention' end;c.error='A message outcome is unknown. Check the sending account; it will not be resent automatically.';c.approved_hash=null;c.lease_token=null;c.lease_until=null;
 elsif p_op='rejected' then
  update public.campaign_recipients set status=case when c.status='cancelled' then 'skipped' when p_payload->>'kind'='auth' then 'pending' when p_payload->>'kind' in ('rate','quota') and attempts<4 then 'pending' else 'failed' end,
   reason=p_payload->>'message',receipt=p_payload->'receipt',dispatched_at=null where campaign_id=p_id and row=r.row;
  update public.campaign_contact_reservations set status='reserved' where organization_id=p_org and recipient=r.recipient;
  delete from public.campaign_contact_reservations x where x.campaign_id=p_id and x.row=r.row and exists(select 1 from public.campaign_recipients item_row where item_row.campaign_id=p_id and item_row.row=r.row and item_row.status in ('failed','skipped'));
  c.available_at=now()+make_interval(secs=>greatest(60,least(86400,coalesce((p_payload->>'retryAfter')::integer,60))));c.lease_token=null;c.lease_until=null;
  if p_payload->>'kind' in ('auth','invalid') and c.status<>'cancelled' then c.status='requires_attention';c.error=p_payload->>'message';c.approved_hash=null;end if;
 elsif p_op<>'snapshot' then raise exception 'Unsupported campaign command';
 end if;
 update public.campaign_deliveries set setup=c.setup,transport=c.transport,status=c.status,checks=c.checks,observation=c.observation,manifest_hash=c.manifest_hash,approved_hash=c.approved_hash,approved_until=c.approved_until,revision=c.revision,lease_token=c.lease_token,lease_until=c.lease_until,available_at=c.available_at,error=c.error,updated_at=now() where id=p_id;
 if p_op not in ('snapshot','progress') then
  insert into public.ai_job_events(job_id,organization_id,user_id,kind,message) values(p_id,p_org,p_actor,'campaign.'||p_op,
   case p_op when 'approve' then 'Exact campaign authorized for scheduled sending.' when 'sent' then 'Sending provider verified one sent message.' when 'cancel' then 'Delivery cancelled; an already dispatched message may still complete.' else 'Campaign delivery: '||replace(p_op,'_',' ') end);
 end if;
 if p_op='snapshot' then
  return jsonb_build_object('campaign',to_jsonb(c)-'source'-'lease_token','counts',(select jsonb_object_agg(s,n) from (select status s,count(*) n from public.campaign_recipients where campaign_id=p_id group by status) x),
   'total',(select count(*) from public.campaign_recipients where campaign_id=p_id and ((p_payload->>'filter')='all' or status=p_payload->>'filter') and (coalesce(p_payload->>'search','')='' or strpos(lower(recipient||' '||business||' '||subject),lower(p_payload->>'search'))>0)),
   'recipients',(select coalesce(jsonb_agg(to_jsonb(x)-'dispatch_token'),'[]') from (select * from public.campaign_recipients where campaign_id=p_id and ((p_payload->>'filter')='all' or status=p_payload->>'filter') and (coalesce(p_payload->>'search','')='' or strpos(lower(recipient||' '||business||' '||subject),lower(p_payload->>'search'))>0) order by row limit 20 offset greatest(0,least(500,(p_payload->>'page')::integer))*20) x));
 end if;
 return to_jsonb(c)||jsonb_build_object('dispatched',p_op='dispatch' and c.lease_token is not null);
end $$;

create function public.campaign_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.campaign_deliveries;r public.campaign_recipients;
begin
 for c in select * from public.campaign_deliveries where lease_until<now() or exists(select 1 from public.campaign_recipients recovery_row where recovery_row.campaign_id=id and recovery_row.status='dispatched' and recovery_row.dispatched_at<now()-interval '3 minutes') for update skip locked loop
  update public.campaign_recipients set status='uncertain',reason='Worker restarted after dispatch; no automatic resend' where campaign_id=c.id and status='dispatched';
  if found then update public.campaign_deliveries set status=case when status='cancelled' then status else 'requires_attention' end,approved_hash=null,error='A message outcome is unknown after worker restart.' where id=c.id;end if;
  update public.campaign_recipients set status='pending' where campaign_id=c.id and status='reserved';
  update public.campaign_deliveries set lease_token=null,lease_until=null where id=c.id;
 end loop;
 for c in select * from public.campaign_deliveries where status='running' and lease_token is null and not exists(select 1 from public.campaign_recipients queue_row where queue_row.campaign_id=id and queue_row.status in ('pending','reserved','dispatched','verifying')) for update skip locked loop
  update public.campaign_deliveries set status=case when exists(select 1 from public.campaign_recipients where campaign_id=c.id and status in ('failed','uncertain')) then 'requires_attention' else 'completed' end where id=c.id returning * into c;
  update public.ai_jobs set status=case when c.status='completed' then 'completed' else 'blocked' end,state=jsonb_set(state,'{outcome}',to_jsonb(case when c.status='completed' then 'completed' else 'partially_completed' end::text)),error=case when c.status='completed' then null else 'Campaign finished with failed or uncertain recipients.' end where id=c.id;
 end loop;
 select * into c from public.campaign_deliveries where available_at<=now() and lease_token is null and
 (status in ('checking','running') or exists(select 1 from public.campaign_recipients queue_row where queue_row.campaign_id=id and queue_row.status='verifying'))
 order by available_at for update skip locked limit 1;
 if not found then return null;end if;
 if c.status='running' and (c.approved_hash is distinct from c.manifest_hash or (c.approved_until is null or c.approved_until<=now())) then update public.campaign_deliveries set status='ready',approved_hash=null where id=c.id;return null;end if;
 if c.status='running' and coalesce((c.observation->>'checkedAt')::timestamptz,'-infinity')<now()-interval '15 minutes' then
  c.status='checking';c.observation='{}';
 end if;
 update public.campaign_deliveries set status=c.status,observation=c.observation,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes' where id=c.id returning * into c;
 if c.status='checking' then
  select * into r from public.campaign_recipients where campaign_id=c.id and status='pending' order by row limit 1;
 else
  select * into r from public.campaign_recipients where campaign_id=c.id and (status='verifying' or (c.status='running' and status='pending')) order by (status='verifying') desc,row for update skip locked limit 1;
  if r.status='pending' then update public.campaign_recipients set status='reserved' where campaign_id=c.id and row=r.row returning * into r;end if;
 end if;
 return to_jsonb(c)||jsonb_build_object('recipients',case when r.row is null then '[]'::jsonb else jsonb_build_array(to_jsonb(r)) end);
end $$;
revoke all on function public.campaign_hash(uuid),public.campaign_suppress(uuid,text,text),public.campaign_command(text,uuid,uuid,uuid,jsonb,uuid),public.campaign_claim() from public,anon,authenticated;
grant execute on function public.campaign_hash(uuid),public.campaign_suppress(uuid,text,text),public.campaign_command(text,uuid,uuid,uuid,jsonb,uuid),public.campaign_claim() to service_role;
create function public.campaign_parent_control() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='cancelled' and old.status is distinct from new.status then
  update public.campaign_deliveries set status='cancelled',approved_hash=null,lease_token=null,lease_until=null where id=new.id and status<>'completed';
  update public.campaign_recipients set status='skipped',reason='source_job_cancelled' where campaign_id=new.id and status in ('pending','reserved');
 elsif new.status='paused' and old.status is distinct from new.status then
  update public.campaign_deliveries set status='paused',lease_token=null,lease_until=null where id=new.id and status in ('running','checking','ready');
  update public.campaign_recipients set status='pending' where campaign_id=new.id and status='reserved';
 end if;
 return new;
end $$;
create trigger campaign_parent_control after update of status on public.ai_jobs for each row execute function public.campaign_parent_control();
revoke all on function public.campaign_parent_control() from public,anon,authenticated;
commit;
