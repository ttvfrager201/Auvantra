begin;
alter table public.billing_app_slots add column expires_at timestamptz;
alter table public.billing_app_slots add column confirmed boolean not null default false;
create or replace function public.ai_reserve_app_slot(p_org uuid,p_slug text,p_connected text[]) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; n bigint;
begin
 perform 1 from public.organizations where id=p_org for update;
 p:=public.ai_current_plan(p_org);
 if length(p_slug) not between 1 and 100 then raise exception 'Invalid application'; end if;
 delete from public.billing_app_slots where organization_id=p_org and not confirmed and expires_at<now();
 insert into public.billing_app_slots(organization_id,slug,confirmed) select p_org,unnest(p_connected),true on conflict(organization_id,slug) do update set confirmed=true,expires_at=null;
 if exists(select 1 from public.billing_app_slots where organization_id=p_org and slug=p_slug) then return; end if;
 select count(*) into n from public.billing_app_slots where organization_id=p_org;
 if p.applications is not null and n>=p.applications then raise exception 'Connected application limit reached. Disconnect an app or upgrade in Billing & usage.'; end if;
 insert into public.billing_app_slots(organization_id,slug,expires_at) values(p_org,p_slug,now()+interval '30 minutes');
end $$;
create function public.ai_assert_app_access(p_org uuid,p_slug text,p_connected text[]) returns void language plpgsql security definer set search_path='' as $$
declare p public.billing_plan_catalog; allowed boolean;
begin
 perform 1 from public.organizations where id=p_org for update;
 p:=public.ai_current_plan(p_org);
 insert into public.billing_app_slots(organization_id,slug,confirmed) select p_org,unnest(p_connected),true on conflict(organization_id,slug) do update set confirmed=true,expires_at=null;
 select exists(select 1 from (select slug from public.billing_app_slots where organization_id=p_org and confirmed order by created_at,slug limit p.applications) eligible where slug=p_slug) into allowed;
 if not allowed then raise exception 'This app exceeds the current subscription limit. Disconnect an app or upgrade. Existing connections are preserved.'; end if;
end $$;
revoke all on function public.ai_assert_app_access(uuid,text,text[]) from public,anon,authenticated;
grant execute on function public.ai_assert_app_access(uuid,text,text[]) to service_role;
commit;
