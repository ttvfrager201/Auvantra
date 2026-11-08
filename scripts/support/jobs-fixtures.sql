-- Synthetic identities, isolated from real provider accounts.
insert into auth.users(id,email,email_confirmed_at) values
 ('10000000-0000-4000-8000-000000000001','owner@example.invalid',now()),
 ('10000000-0000-4000-8000-000000000002','other@example.invalid',now());
insert into public.organizations(id,name,owner_id) values
 ('20000000-0000-4000-8000-000000000001','Test workspace','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000002','Other workspace','10000000-0000-4000-8000-000000000002');
insert into public.organization_members(organization_id,user_id,role) values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','owner'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','owner');
insert into public.agents(id,organization_id,name,template,instructions,status,tool_limit) values
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Test employee','Supervisor','Use authorized test records only.','active',10),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002','Other employee','Supervisor','Use authorized test records only.','active',10);
-- Latest migrations require a paid fixture entitlement before job creation.
do $$ begin
 if to_regclass('public.billing_plan_catalog') is not null then
  update public.subscriptions set status='active',plan_id='business',price_id='price_test_business',period_start=now(),period_end=now()+interval '1 month';
 end if;
end $$;
