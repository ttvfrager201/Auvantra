begin;
grant select,insert,update on public.subscriptions to service_role;
alter table public.subscriptions add column if not exists stripe_event_created bigint not null default 0;
create or replace function public.ai_sync_subscription(p_org uuid,p_customer text,p_subscription text,p_status text,p_price text,p_period_end timestamptz,p_event text,p_created bigint)
returns void language plpgsql security definer set search_path='' as $$
declare current_row public.subscriptions;
begin
 select * into current_row from public.subscriptions where organization_id=p_org for update;
 if not found or current_row.stripe_customer_id is distinct from p_customer then raise exception 'Billing account mismatch'; end if;
 if exists(select 1 from public.webhook_events where provider='stripe' and external_event_id=p_event) then return; end if;
 if p_created >= current_row.stripe_event_created and not (
   p_created=current_row.stripe_event_created and current_row.status in ('canceled','unpaid','past_due','paused','incomplete_expired') and p_status in ('active','trialing')
 ) then
  if current_row.stripe_subscription_id is not null and current_row.stripe_subscription_id<>p_subscription and current_row.status not in ('canceled','incomplete_expired','free') then raise exception 'Another subscription is already active'; end if;
  update public.subscriptions set stripe_subscription_id=p_subscription,status=p_status,price_id=p_price,period_end=p_period_end,stripe_event_created=p_created where organization_id=p_org;
 end if;
 insert into public.webhook_events(provider,external_event_id,payload_digest) values('stripe',p_event,p_subscription) on conflict do nothing;
end $$;
revoke all on function public.ai_sync_subscription(uuid,text,text,text,text,timestamptz,text,bigint) from public,anon,authenticated;
grant execute on function public.ai_sync_subscription(uuid,text,text,text,text,timestamptz,text,bigint) to service_role;
alter table public.subscriptions add column if not exists checkout_key uuid;
alter table public.subscriptions add column if not exists checkout_price text;
alter table public.subscriptions add column if not exists checkout_expires timestamptz;
create or replace function public.ai_reserve_checkout(p_org uuid,p_customer text,p_price text,p_key uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.subscriptions;
begin
 select * into s from public.subscriptions where organization_id=p_org for update;
 if not found or s.stripe_customer_id is distinct from p_customer then raise exception 'Billing account mismatch'; end if;
 if s.stripe_subscription_id is not null and s.status not in ('canceled','incomplete_expired','free') then raise exception 'An existing subscription must be managed in the billing portal'; end if;
 if s.checkout_key is not null and s.checkout_expires>now() then
  if s.checkout_price<>p_price then raise exception 'A different checkout is already open. Finish it or wait for it to expire'; end if;
  return jsonb_build_object('key',s.checkout_key,'expires',extract(epoch from s.checkout_expires)::bigint);
 end if;
 update public.subscriptions set checkout_key=p_key,checkout_price=p_price,checkout_expires=now()+interval '1 hour' where organization_id=p_org returning * into s;
 return jsonb_build_object('key',s.checkout_key,'expires',extract(epoch from s.checkout_expires)::bigint);
end $$;
revoke all on function public.ai_reserve_checkout(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.ai_reserve_checkout(uuid,text,text,uuid) to service_role;

commit;
