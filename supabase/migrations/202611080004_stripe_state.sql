begin;
create function public.ai_sync_billing_state(p_org uuid,p_customer text,p_subscription text,p_status text,p_price text,p_plan text,p_start timestamptz,p_end timestamptz,p_trial_end timestamptz,p_cancel boolean,p_canceled timestamptz,p_event text,p_created bigint)
returns void language plpgsql security definer set search_path='' as $$
declare s public.subscriptions;
begin
 select * into s from public.subscriptions where organization_id=p_org for update;
 if not found or s.stripe_customer_id is distinct from p_customer then raise exception 'Billing account mismatch'; end if;
 if exists(select 1 from public.webhook_events where provider='stripe' and external_event_id=p_event) then return; end if;
 if p_created>=s.stripe_event_created then
  if s.stripe_subscription_id is not null and s.stripe_subscription_id<>p_subscription and s.status not in ('canceled','incomplete_expired','free','trialing','trial_ineligible') then raise exception 'Another subscription is active'; end if;
  if p_plan not in ('starter','pro','business') then raise exception 'Unconfigured subscription price'; end if;
  update public.subscriptions set stripe_subscription_id=p_subscription,status=p_status,price_id=p_price,plan_id=p_plan,
   period_start=p_start,period_end=p_end,trial_end=p_trial_end,cancel_at_period_end=p_cancel,canceled_at=p_canceled,
   synchronized_at=now(),stripe_event_created=p_created where organization_id=p_org;
 end if;
 insert into public.webhook_events(provider,external_event_id,payload_digest) values('stripe',p_event,p_subscription) on conflict do nothing;
end $$;
revoke all on function public.ai_sync_billing_state(uuid,text,text,text,text,text,timestamptz,timestamptz,timestamptz,boolean,timestamptz,text,bigint) from public,anon,authenticated;
grant execute on function public.ai_sync_billing_state(uuid,text,text,text,text,text,timestamptz,timestamptz,timestamptz,boolean,timestamptz,text,bigint) to service_role;
commit;
