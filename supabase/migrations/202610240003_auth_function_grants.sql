begin;
-- Supabase projects may grant functions directly to anon through default
-- privileges. Revoking PUBLIC alone does not remove those explicit grants.
revoke all on function public.create_workspace(text),public.is_org_member(uuid),public.is_org_owner(uuid) from anon;
grant execute on function public.create_workspace(text),public.is_org_member(uuid),public.is_org_owner(uuid) to authenticated;
commit;
