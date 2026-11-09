begin;
-- Lower the permanent Free message allowance without resetting observed usage.
update public.billing_plan_catalog set chat_messages=10 where id='free';
commit;
