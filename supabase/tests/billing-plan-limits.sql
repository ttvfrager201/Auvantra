-- Exact plan boundaries in an isolated database; never run against a customer workspace.
begin;
do $$
declare
 actor uuid := '11111111-1111-4111-8111-111111111111';
 org uuid; p public.billing_plan_catalog; spec record; meter record;
 r uuid; last_reservation uuid; snapshot record; existing bigint; i integer;
begin
 for spec in select * from (values
  ('starter',300,50,1000,2,5),
  ('pro',1200,200,3500,5,20),
  ('business',4000,750,12000,15,null::integer)
 ) as expected(id,chat_messages,workflow_runs,work_credits,employees,applications) loop
  select * into p from public.billing_plan_catalog where id=spec.id;
  if p.id is null or row(p.chat_messages,p.workflow_runs,p.work_credits,p.employees,p.applications)
      is distinct from row(spec.chat_messages,spec.workflow_runs,spec.work_credits,spec.employees,spec.applications) then
   raise exception 'Plan catalog mismatch: %',spec.id;
  end if;
  actor := gen_random_uuid();
  insert into auth.users(id,email,email_confirmed_at) values(actor,'boundary-'||p.id||'@example.invalid',now());
  org := gen_random_uuid();
  insert into public.organizations(id,name,owner_id) values(org,'Boundary test '||p.id,actor);
  insert into public.organization_members values(org,actor,'owner');
  update public.subscriptions set stripe_customer_id='cus_boundary_'||p.id where organization_id=org;
  perform public.ai_sync_billing_state(org,'cus_boundary_'||p.id,'sub_boundary_'||p.id,'active','price_'||p.id,p.id,now(),now()+interval '1 month',null,false,null,'evt_boundary_'||p.id,1000);
  if (public.ai_current_plan(org)).id<>p.id then raise exception 'Wrong entitlement for %',p.id; end if;
  for meter in select * from (values
    ('chat_messages',p.chat_messages),('workflow_runs',p.workflow_runs),('work_credits',p.work_credits)
   ) as limits(name,allowance) loop
   -- Reserved work counts immediately, including requests in other tabs.
   r := public.ai_reserve_allowance(org,actor,meter.name,'fill',meter.allowance,meter.allowance,current_date,'boundary-test');
   begin
    perform public.ai_reserve_allowance(org,actor,meter.name,'excess-held',1,meter.allowance,current_date,'boundary-test');
    raise exception 'Reserved quota bypass: % %',p.id,meter.name;
   exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
   -- Settlement returns the unused estimate; the very last unit remains usable.
   perform public.ai_settle_allowance(r,meter.allowance-1);
   last_reservation := public.ai_reserve_allowance(org,actor,meter.name,'last-unit',1,meter.allowance,current_date,'boundary-test');
   perform public.ai_settle_allowance(last_reservation,1);
   if public.ai_reserve_allowance(org,actor,meter.name,'last-unit',1,meter.allowance,current_date,'boundary-test')<>last_reservation then
    raise exception 'Retry created another reservation';
   end if;
   perform public.ai_settle_allowance(last_reservation,1);
   select coalesce(sum(quantity),0) into existing from public.usage_ledger l where l.organization_id=org and l.meter=meter.name and l.period_start=current_date;
   if existing<>meter.allowance then raise exception 'Exact boundary failed: % %',p.id,meter.name; end if;
   begin
    perform public.ai_reserve_allowance(org,actor,meter.name,'excess-settled',1,meter.allowance,current_date,'boundary-test');
    raise exception 'Settled quota bypass: % %',p.id,meter.name;
   exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
   -- A different billing cycle has independent capacity.
   r := public.ai_reserve_allowance(org,actor,meter.name,'next-cycle',1,meter.allowance,current_date+32,'boundary-test');
   perform public.ai_settle_allowance(r,0);
   r := public.ai_reserve_allowance(org,actor,meter.name,'released-capacity',1,meter.allowance,current_date+32,'boundary-test');
   perform public.ai_settle_allowance(r,1);
   -- Observed provider usage above an estimate must block further work.
   r := public.ai_reserve_allowance(org,actor,meter.name,'partial',meter.allowance+10,meter.allowance,current_date+64,'boundary-test',true);
   if (select quantity from public.usage_reservations where id=r)<>meter.allowance then raise exception 'Partial reserve exceeds capacity'; end if;
   perform public.ai_settle_allowance(r,meter.allowance+2);
   begin
    perform public.ai_reserve_allowance(org,actor,meter.name,'after-overrun',1,meter.allowance,current_date+64,'boundary-test');
    raise exception 'Observed overrun bypass';
   exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
  end loop;
  -- Alex counts toward the active employee limit for each plan.
  perform set_config('request.jwt.claim.sub',actor::text,true);
  for i in 2..p.employees loop
   perform public.create_agent(org,'Boundary employee '||i,'Sales','Assist with authorized requests.');
  end loop;
  begin
   perform public.create_agent(org,'Excess employee','Sales','Assist with authorized requests.');
   raise exception 'Employee boundary bypass: %',p.id;
  exception when raise_exception then if SQLERRM not like 'AI employee limit reached%' then raise; end if; end;
  -- Fill a separate period to leave exactly three units for parallel race tests.
  r := public.ai_reserve_allowance(org,actor,'work_credits','race-fill',p.work_credits-3,p.work_credits,current_date+96,'boundary-test');
  perform public.ai_settle_allowance(r,p.work_credits-3);
 end loop;
end $$;
commit;
