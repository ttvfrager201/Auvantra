begin;
insert into auth.users(id,email,email_confirmed_at) values('11111111-1111-4111-8111-111111111111','billing-test@example.invalid',now());
insert into public.organizations(id,name,owner_id) values('22222222-2222-4222-8222-222222222222','Billing test','11111111-1111-4111-8111-111111111111');
insert into public.organization_members values('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','owner');
do $$
declare org uuid:='22222222-2222-4222-8222-222222222222'; actor uuid:='11111111-1111-4111-8111-111111111111'; r uuid; r2 uuid; total bigint;
begin
 if (select status from public.subscriptions where organization_id=org)<>'inactive' then raise exception 'New workspace unexpectedly received free execution'; end if;
 r:=public.ai_reserve_allowance(org,actor,'chat_messages','chat1',1,1,current_date,'test');
 r2:=public.ai_reserve_allowance(org,actor,'chat_messages','chat1',1,1,current_date,'test');
 if r<>r2 then raise exception 'Duplicate reserve'; end if;
 begin perform public.ai_reserve_allowance(org,actor,'chat_messages','chat2',1,1,current_date,'test'); raise exception 'Limit bypass'; exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
 perform public.ai_settle_allowance(r,0); -- failed response releases capacity
 r2:=public.ai_reserve_allowance(org,actor,'chat_messages','chat3',1,1,current_date,'test');
 perform public.ai_settle_allowance(r2,1);
 perform public.ai_settle_allowance(r2,1);
 select sum(quantity) into total from public.usage_ledger where organization_id=org and meter='chat_messages';
 if total<>1 then raise exception 'Duplicate settlement'; end if;
 perform public.ai_reserve_allowance(org,actor,'chat_messages','next-cycle',1,1,(current_date+interval '1 month')::date,'test');
 begin perform public.ai_reserve_allowance(org,gen_random_uuid(),'work_credits','foreign',1,10,current_date,'test'); raise exception 'Isolation bypass'; exception when raise_exception then if SQLERRM<>'Workspace access denied' then raise; end if; end;
 update public.subscriptions set stripe_customer_id='cus_test' where organization_id=org;
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_pro','pro',now(),now()+interval '1 month',null,false,null,'evt_2',200);
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','canceled','price_pro','pro',now(),now()+interval '1 month',null,false,null,'evt_1',100);
 if (select status from public.subscriptions where organization_id=org)<>'active' then raise exception 'Out-of-order event reverted access'; end if;
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_pro','pro',now(),now()+interval '1 month',null,false,null,'evt_2',200);
 if (public.ai_current_plan(org)).employees<>5 then raise exception 'Paid entitlement'; end if;
 update public.subscriptions set status='past_due' where organization_id=org;
 begin perform public.ai_current_plan(org); raise exception 'Payment bypass'; exception when raise_exception then if SQLERRM not like 'Choose a subscription%' then raise; end if; end;
 update public.subscriptions set status='trialing',trial_end=now()-interval '1 second' where organization_id=org;
 begin perform public.ai_current_plan(org); raise exception 'Trial expiry bypass'; exception when raise_exception then if SQLERRM not like 'Choose a subscription%' then raise; end if; end;
 r:=public.ai_reserve_allowance(org,actor,'work_credits','credits',10,100,current_date,'test');
 perform public.ai_settle_allowance(r,4);
 if (select available from public.credit_balances where organization_id=org)<>96 then raise exception 'Credit settlement balance'; end if;
 perform public.ai_refund_usage((select id from public.usage_ledger where organization_id=org and meter='work_credits' and idempotency_key='credits'),2,'refund-test');
 perform public.ai_refund_usage((select id from public.usage_ledger where organization_id=org and meter='work_credits' and idempotency_key='credits'),2,'refund-test');
 if (select available from public.credit_balances where organization_id=org)<>98 then raise exception 'Credit refund balance'; end if;
 begin update public.usage_ledger set quantity=99 where organization_id=org; raise exception 'Ledger mutation allowed'; exception when raise_exception then if SQLERRM not like 'Billing records are immutable%' then raise; end if; end;
 if public.ai_trial_identity('Test.Name+trial@gmail.com')<>public.ai_trial_identity('testname@googlemail.com') then raise exception 'Trial alias bypass'; end if;
 -- Upgrade and downgrade preserve employees while enforcing active capacity.
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_pro','pro',now(),now()+interval '1 month',null,false,null,'evt_upgrade',300);
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform public.create_agent(org,'Employee A','Sales','Assist with authorized requests.');
 perform public.create_agent(org,'Employee B','Sales','Assist with authorized requests.');
 perform public.create_agent(org,'Employee C','Sales','Assist with authorized requests.');
 perform public.create_agent(org,'Employee D','Sales','Assist with authorized requests.');
 begin perform public.create_agent(org,'Employee E','Sales','Assist with authorized requests.'); raise exception 'Employee limit bypass'; exception when raise_exception then if SQLERRM not like 'AI employee limit reached%' then raise; end if; end;
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_starter','starter',now(),now()+interval '1 month',null,true,null,'evt_downgrade',400);
 if (select count(*) from public.agents where organization_id=org and status='active')<>2 then raise exception 'Downgrade active count'; end if;
 if (select count(*) from public.agents where organization_id=org)<>5 then raise exception 'Downgrade deleted records'; end if;
 perform public.ai_reserve_app_slot(org,'gmail',array[]::text[]);
 perform public.ai_reserve_app_slot(org,'calendar',array['gmail']);
 perform public.ai_reserve_app_slot(org,'slack',array['gmail','calendar']);
 perform public.ai_reserve_app_slot(org,'github',array['gmail','calendar','slack']);
 perform public.ai_reserve_app_slot(org,'notion',array['gmail','calendar','slack','github']);
 begin perform public.ai_reserve_app_slot(org,'extra',array[]::text[]); raise exception 'App capacity bypass'; exception when raise_exception then if SQLERRM not like 'Connected application limit reached%' then raise; end if; end;
 -- Scheduled workflows, triggers and running-job concurrency are enforced in SQL.
 insert into public.ai_jobs(id,organization_id,user_id,employee_id,objective,mode,definition,request_key,schedule)
 select gen_random_uuid(),org,actor,(select id from public.agents where organization_id=org and status='active' order by created_at,id limit 1),'Authorized scheduled test','review','{}','schedule-limit-'||i,'{}' from generate_series(1,3)i;
 begin
  insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,schedule)
  values(org,actor,(select id from public.agents where organization_id=org and status='active' limit 1),'Authorized scheduled test','review','{}','schedule-limit-excess','{}');
  raise exception 'Schedule bypass';
 exception when raise_exception then if SQLERRM<>'Scheduled workflow limit reached' then raise; end if; end;
 update public.ai_jobs set status='running' where organization_id=org and request_key='schedule-limit-1';
 begin update public.ai_jobs set status='running' where organization_id=org and request_key='schedule-limit-2'; raise exception 'Concurrency bypass'; exception when raise_exception then if SQLERRM<>'Concurrent job limit reached' then raise; end if; end;
 insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,event_instance)
 values(org,actor,(select id from public.agents where organization_id=org and status='active' limit 1),'Authorized app event test','review','{}','event-limit-1','event-one');
 begin
  insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,event_instance)
  values(org,actor,(select id from public.agents where organization_id=org and status='active' limit 1),'Authorized app event test','review','{}','event-limit-2','event-two');
  raise exception 'Trigger bypass';
 exception when raise_exception then if SQLERRM<>'App trigger limit reached' then raise; end if; end;
 -- Native and legacy runners share one concurrency allowance.
 begin perform public.ai_claim_legacy_execution(org,'legacy-overlap'); raise exception 'Shared concurrency bypass'; exception when raise_exception then if SQLERRM<>'Concurrent job limit reached' then raise; end if; end;
 update public.ai_jobs set status='paused' where organization_id=org;
 update public.ai_jobs set status='queued' where organization_id=org and request_key='schedule-limit-2';
 r:=public.ai_claim_legacy_execution(org,'legacy-one');
 if public.ai_job_claim() is not null then raise exception 'Native runner bypassed legacy lease'; end if;
 perform public.ai_release_legacy_execution('legacy-one',r);
 update public.ai_jobs set status='paused' where organization_id=org;
 perform public.ai_set_legacy_resource(org,'legacy-s1','scheduled_workflows',true);
 perform public.ai_set_legacy_resource(org,'legacy-s2','scheduled_workflows',true);
 perform public.ai_set_legacy_resource(org,'legacy-s3','scheduled_workflows',true);
 begin perform public.ai_set_legacy_resource(org,'legacy-s4','scheduled_workflows',true); raise exception 'Legacy schedule bypass'; exception when raise_exception then if SQLERRM not like 'Active resource limit reached%' then raise; end if; end;
 -- Existing excess members retain records but cannot bypass execution seats after downgrade.
 insert into auth.users(id,email,email_confirmed_at) values('55555555-5555-4555-8555-555555555555','seat@example.invalid',now());
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_pro','pro',now(),now()+interval '1 month',null,false,null,'evt_add_seat',500);
 insert into public.organization_members values(org,'55555555-5555-4555-8555-555555555555','member');
 perform public.ai_assert_billing_member(org,'55555555-5555-4555-8555-555555555555');
 perform public.ai_sync_billing_state(org,'cus_test','sub_test','active','price_starter','starter',now(),now()+interval '1 month',null,false,null,'evt_remove_seat',600);
 begin perform public.ai_assert_billing_member(org,'55555555-5555-4555-8555-555555555555'); raise exception 'Downgrade seat bypass'; exception when raise_exception then if SQLERRM not like 'Workspace member execution limit reached%' then raise; end if; end;
 perform public.ai_assert_billing_member(org,actor);
 if (select count(*) from public.organization_members where organization_id=org)<>2 then raise exception 'Downgrade deleted membership'; end if;
 -- A signed success redirect alone cannot change access; only service RPC can sync.
 if has_function_privilege('authenticated','public.ai_sync_billing_state(uuid,text,text,text,text,text,timestamptz,timestamptz,timestamptz,boolean,timestamptz,text,bigint)','execute') then raise exception 'Client subscription sync bypass'; end if;
 if has_function_privilege('authenticated' ,'public.ai_settle_allowance(uuid,bigint)','execute') then raise exception 'Client can settle'; end if;
 if has_table_privilege('authenticated','public.provider_cost_events','select') then raise exception 'Private costs exposed'; end if;
 if has_table_privilege('authenticated','public.usage_ledger','insert') then raise exception 'Ledger client mutable'; end if;
end $$;
insert into auth.users(id,email,email_confirmed_at) values('33333333-3333-4333-8333-333333333333','other@example.invalid',now());
insert into public.organizations(id,name,owner_id) values('44444444-4444-4444-8444-444444444444','Other tenant','33333333-3333-4333-8333-333333333333');
insert into public.organization_members values('44444444-4444-4444-8444-444444444444','33333333-3333-4333-8333-333333333333','owner');
set local role authenticated;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $$ begin
 if exists(select 1 from public.usage_ledger where organization_id='22222222-2222-4222-8222-222222222222') then raise exception 'Cross-tenant usage visible'; end if;
 if exists(select 1 from public.subscriptions where organization_id='22222222-2222-4222-8222-222222222222') then raise exception 'Cross-tenant billing visible'; end if;
 if exists(select 1 from public.usage_reservations where organization_id='22222222-2222-4222-8222-222222222222') then raise exception 'Cross-tenant reservations visible'; end if;
end $$;
reset role;
commit;
