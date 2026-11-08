begin;
alter table public.credit_balances add column if not exists allowance bigint not null default 0;
create function public.ai_refresh_credit_balance() returns trigger language plpgsql security definer set search_path='' as $$
declare used bigint; held bigint; b public.credit_balances;
begin
 if new.meter<>'work_credits' then return new; end if;
 select * into b from public.credit_balances where organization_id=new.organization_id;
 if b.period_start is distinct from new.period_start then return new; end if;
 select coalesce(sum(quantity),0) into used from public.usage_ledger where organization_id=new.organization_id and meter='work_credits' and period_start=new.period_start;
 select coalesce(sum(quantity),0) into held from public.usage_reservations where organization_id=new.organization_id and meter='work_credits' and period_start=new.period_start and settled_at is null;
 update public.credit_balances set consumed=greatest(used,0),reserved=held,available=greatest(0,allowance-used-held),updated_at=now() where organization_id=new.organization_id;
 return new;
end $$;
create trigger billing_balance_reservation after insert or update on public.usage_reservations for each row execute function public.ai_refresh_credit_balance();
create trigger billing_balance_ledger after insert on public.usage_ledger for each row execute function public.ai_refresh_credit_balance();
create function public.ai_immutable_billing_record() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'Billing records are immutable; record an adjustment instead'; end $$;
create trigger billing_ledger_immutable before update or delete on public.usage_ledger for each row execute function public.ai_immutable_billing_record();
create trigger billing_cost_immutable before update or delete on public.provider_cost_events for each row execute function public.ai_immutable_billing_record();
-- Refunds are compensating records; never rewrite historical usage.
alter table public.usage_ledger drop constraint usage_ledger_quantity_check;
alter table public.usage_ledger add constraint usage_ledger_quantity_check check(quantity<>0);
create function public.ai_refund_usage(p_original uuid,p_quantity bigint,p_key text) returns void language plpgsql security definer set search_path='' as $$
declare l public.usage_ledger; refunded bigint;
begin
 select * into l from public.usage_ledger where id=p_original;
 if not found or l.quantity<=0 or p_quantity<=0 or length(p_key) not between 1 and 200 then raise exception 'Invalid refund'; end if;
 perform pg_advisory_xact_lock(hashtextextended(l.organization_id::text||':'||l.meter||':'||l.period_start::text,0));
 if exists(select 1 from public.usage_ledger where organization_id=l.organization_id and meter=l.meter and period_start=l.period_start and idempotency_key='refund:'||p_key) then return; end if;
 select coalesce(-sum(quantity),0) into refunded from public.usage_ledger where reference_id=p_original::text and quantity<0;
 if refunded+p_quantity>l.quantity then raise exception 'Refund exceeds original usage'; end if;
 insert into public.usage_ledger(organization_id,user_id,meter,quantity,period_start,idempotency_key,policy_version,reference_id)
 values(l.organization_id,l.user_id,l.meter,-p_quantity,l.period_start,'refund:'||p_key,l.policy_version,p_original::text);
end $$;
revoke all on function public.ai_refund_usage(uuid,bigint,text),public.ai_refresh_credit_balance(),public.ai_immutable_billing_record() from public,anon,authenticated;
grant execute on function public.ai_refund_usage(uuid,bigint,text) to service_role;
commit;
