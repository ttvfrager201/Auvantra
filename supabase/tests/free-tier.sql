-- Disposable database only. Test the free product boundaries without Stripe.
begin;
do $$
declare actor uuid:=gen_random_uuid();org uuid:=gen_random_uuid();p public.billing_plan_catalog;employee uuid;
 r uuid;i integer;j uuid;period date:=date_trunc('month',now() at time zone 'UTC')::date;
begin
 insert into auth.users(id,email,email_confirmed_at) values(actor,'free-boundary@example.invalid',now());
 insert into public.organizations(id,name,owner_id) values(org,'Free boundary',actor);
 insert into public.organization_members values(org,actor,'owner');
 perform set_config('request.jwt.claim.sub',actor::text,true);
 p:=public.ai_current_plan(org);
 if row(p.id,p.price_cents,p.chat_messages,p.workflow_runs,p.work_credits,p.employees,p.applications,p.members,p.history_days)
  is distinct from row('free'::text,0,10,25,250,2,1,1,7) then raise exception 'Free catalog mismatch'; end if;
 if public.ai_billing_period_start(org)<>period then raise exception 'Free period mismatch'; end if;
 perform public.ai_assert_billing_member(org,actor);
 -- The eleventh monthly Alex message is refused.
 for i in 1..10 loop
  r:=public.ai_reserve_allowance(org,actor,'chat_messages','free-message-'||i,1,p.chat_messages,period,'test');
  perform public.ai_settle_allowance(r,1);
 end loop;
 begin perform public.ai_reserve_allowance(org,actor,'chat_messages','free-message-excess',1,p.chat_messages,period,'test'); raise exception 'Message allowance bypass';
 exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
 -- Alex plus one specialist, with approval permissions unchanged.
 select id into employee from public.agents where organization_id=org;
 perform public.ai_assert_employee_access(org,employee);
 perform public.create_agent(org,'Specialist','Sales','Assist with authorized requests.');
 begin perform public.create_agent(org,'Excess','Sales','Assist with authorized requests.'); raise exception 'Employee bypass';
 exception when raise_exception then if SQLERRM not like 'AI employee limit reached%' then raise; end if; end;
 begin insert into public.organization_members values(org,gen_random_uuid(),'member'); raise exception 'Seat bypass';
 exception when raise_exception then if SQLERRM<>'Workspace member limit reached' then raise; end if; end;
 -- OAuth in progress also occupies the sole app slot; retries reuse it.
 perform public.ai_reserve_app_slot(org,'gmail',array[]::text[]);
 perform public.ai_reserve_app_slot(org,'gmail',array['gmail']);
 begin perform public.ai_reserve_app_slot(org,'slack',array['gmail']); raise exception 'Integration bypass';
 exception when raise_exception then if SQLERRM not like 'Connected application limit reached%' then raise; end if; end;
 -- Manual and scheduled workflows share the same active-workflow allowance.
 perform public.ai_set_workflow_resources(org,'manual-one','manual',true,null);
 begin perform public.ai_set_workflow_resources(org,'scheduled-two','scheduled',true,'{"kind":"daily"}'); raise exception 'Workflow bypass';
 exception when raise_exception then if SQLERRM not like 'Active resource limit reached%' then raise; end if; end;
 if exists(select 1 from public.billing_legacy_resources where organization_id=org and resource_key='scheduled-two') then raise exception 'Failed activation leaked slots'; end if;
 perform public.ai_set_workflow_resources(org,'manual-one','manual',false,null);
 begin perform public.ai_set_workflow_resources(org,'fast','scheduled',true,'{"kind":"interval","minutes":60}'); raise exception 'Schedule bypass';
 exception when raise_exception then if SQLERRM not like 'Free includes daily scheduling%' then raise; end if; end;
 begin perform public.ai_set_workflow_resources(org,'event','event',true,null); raise exception 'Trigger bypass';
 exception when raise_exception then if SQLERRM not like 'Active resource limit reached%' then raise; end if; end;
 perform public.ai_set_workflow_resources(org,'daily','scheduled',true,'{"kind":"daily"}');
 -- The durable runner cannot bypass an active saved workflow.
 begin
  insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,schedule)
  values(org,actor,employee,'Authorized free daily job','review','{}','free-daily','{"kind":"daily"}');
  raise exception 'Cross-runner bypass';
 exception when raise_exception then if SQLERRM not like 'Free includes 1 active workflow%' then raise; end if; end;
 perform public.ai_set_workflow_resources(org,'daily','scheduled',false,'{"kind":"daily"}');
 -- Daily durable jobs work without a subscription and consume this month's run allowance.
 insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,schedule)
 values(org,actor,employee,'Authorized free daily job','review','{}','free-daily','{"kind":"daily"}') returning id into j;
 if (select sum(quantity) from public.usage_ledger where organization_id=org and meter='workflow_runs' and period_start=period)<>1 then raise exception 'Free scheduled metering failed'; end if;
 begin perform public.ai_set_workflow_resources(org,'other','manual',true,null); raise exception 'Reverse runner bypass';
 exception when raise_exception then if SQLERRM not like 'Active resource limit reached%' then raise; end if; end;
 update public.ai_jobs set status='paused' where id=j;
 -- Exact monthly run boundary and idempotency.
 for i in 2..25 loop
  r:=public.ai_reserve_allowance(org,actor,'workflow_runs','free-run-'||i,1,p.workflow_runs,period,'test');
  perform public.ai_settle_allowance(r,1);
 end loop;
 begin perform public.ai_reserve_allowance(org,actor,'workflow_runs','free-run-excess',1,p.workflow_runs,period,'test'); raise exception 'Run allowance bypass';
 exception when raise_exception then if SQLERRM<>'USAGE_LIMIT_REACHED' then raise; end if; end;
 r:=public.ai_reserve_allowance(org,actor,'workflow_runs','free-next-month',1,p.workflow_runs,(period+interval '1 month')::date,'test');
 perform public.ai_settle_allowance(r,1);
 -- Paid expiry falls back to Free and seven-day history, without rewriting Stripe records.
 update public.subscriptions set status='active',plan_id='business',period_start=now()-interval '2 months',period_end=now()-interval '1 month' where organization_id=org;
 if (public.ai_current_plan(org)).id<>'free' or public.ai_billing_period_start(org)<>period then raise exception 'Expired paid fallback failed'; end if;
 if public.ai_activity_cutoff(org)<now()-interval '7 days 1 minute' then raise exception 'Free history bypass'; end if;
 if has_function_privilege('authenticated','public.ai_set_workflow_resources(uuid,text,text,boolean,jsonb)','execute') then raise exception 'Client entitlement mutation bypass'; end if;
end $$;
rollback;
