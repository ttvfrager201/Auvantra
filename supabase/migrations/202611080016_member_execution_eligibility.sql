begin;
-- Preserve memberships after downgrades while limiting paid execution. Owners
-- remain eligible; other seats are selected deterministically by subject ID.
create function public.ai_assert_billing_member(p_org uuid,p_user uuid) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; allowed boolean;
begin
 p:=public.ai_current_plan(p_org);
 select exists(select 1 from (select user_id,row_number() over(order by case when role='owner' then 0 else 1 end,user_id) seat from public.organization_members where organization_id=p_org) members where user_id=p_user and seat<=p.members) into allowed;
 if not allowed then raise exception 'Workspace member execution limit reached. Ask the owner to review seats or upgrade. Existing membership data is preserved.'; end if;
end $$;
revoke all on function public.ai_assert_billing_member(uuid,uuid) from public,anon,authenticated;
grant execute on function public.ai_assert_billing_member(uuid,uuid) to service_role;
commit;
