begin;
create or replace function public.ai_meter_usage(p_org uuid,p_user uuid,p_meter text,p_quantity bigint,p_period date,p_key text,p_limit bigint,p_policy text default '2026-11-08-v1')
returns bigint language plpgsql security definer set search_path='' as $$
declare r uuid; used bigint;
begin
 if p_meter in ('chat_messages','workflow_runs','work_credits') then
  r:=public.ai_reserve_allowance(p_org,p_user,p_meter,p_key,p_quantity,p_limit,p_period,p_policy);
  perform public.ai_settle_allowance(r,p_quantity);
 else
  if p_quantity<=0 or p_meter not in ('model_tokens','tool_calls') then raise exception 'Invalid usage'; end if;
  insert into public.usage_ledger(organization_id,user_id,meter,quantity,period_start,idempotency_key,policy_version)
  values(p_org,p_user,p_meter,p_quantity,p_period,p_key,p_policy) on conflict do nothing;
 end if;
 select coalesce(sum(quantity),0) into used from public.usage_ledger where organization_id=p_org and meter=p_meter and period_start=p_period;
 return used;
end $$;
commit;
