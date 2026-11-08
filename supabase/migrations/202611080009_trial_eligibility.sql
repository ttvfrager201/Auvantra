begin;
create function public.ai_trial_identity(p_email text) returns text language sql immutable set search_path='' as $$
 select md5(case when split_part(lower(btrim(p_email)),'@',2) in ('gmail.com','googlemail.com') then replace(split_part(split_part(lower(btrim(p_email)),'@',1),'+',1),'.','')||'@gmail.com' else split_part(split_part(lower(btrim(p_email)),'@',1),'+',1)||'@'||split_part(lower(btrim(p_email)),'@',2) end);
$$;
-- Existing introductory grants also count as claims; claims survive account deletion.
insert into public.trial_claims(identity_hash)
select distinct public.ai_trial_identity(u.email) from public.subscriptions s join public.organizations o on o.id=s.organization_id join auth.users u on u.id=o.owner_id
where s.trial_started_at is not null and u.email is not null on conflict do nothing;
create or replace function public.ai_start_workspace_trial() returns trigger language plpgsql security definer set search_path='' as $$
declare identity_key text; eligible boolean:=false;
begin
 select public.ai_trial_identity(email) into identity_key from auth.users where id=new.owner_id and email_confirmed_at is not null;
 if identity_key is not null then
  insert into public.trial_claims(identity_hash) values(identity_key) on conflict do nothing;
  eligible:=found;
 end if;
 insert into public.subscriptions(organization_id,status,plan_id,trial_started_at,trial_end,period_start,period_end)
 values(new.id,case when eligible then 'trialing' else 'trial_ineligible' end,'trial',now(),case when eligible then now()+interval '7 days' else now() end,now(),case when eligible then now()+interval '7 days' else now() end)
 on conflict(organization_id) do nothing;
 return new;
end $$;
revoke all on function public.ai_trial_identity(text) from public,anon,authenticated;
commit;
