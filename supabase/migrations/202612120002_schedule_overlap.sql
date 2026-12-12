create or replace function public.ai_job_schedule(p_id uuid,p_due timestamptz,p_next timestamptz,p_event text default null,p_input jsonb default null) returns uuid language plpgsql security definer set search_path='' as $$
declare j public.ai_jobs; result uuid; begin
 select * into j from public.ai_jobs where id=p_id for update;
 if not found or j.status in ('paused','cancelled') then return null; end if;
 if p_event is null and (j.next_at is distinct from p_due or p_due>now()) then return null; end if;
 if p_event is null and exists(select 1 from public.ai_jobs where (parent_id=j.id or id=j.id) and status in ('queued','running','waiting_approval','uncertain')) then
   update public.ai_jobs set next_at=p_next where id=j.id;
   perform public.ai_job_log(j,'scheduled','Skipped overlapping schedule occurrence.');
   return null;
 end if;
 insert into public.ai_jobs(organization_id,user_id,employee_id,objective,mode,definition,request_key,parent_id,input)
 values(j.organization_id,j.user_id,j.employee_id,j.objective,j.mode,j.definition,coalesce(p_event,'schedule:'||p_due::text)||':'||j.id,j.id,p_input)
 on conflict(organization_id,user_id,request_key) do nothing returning id into result;
 if p_event is null then update public.ai_jobs set next_at=p_next where id=j.id; end if;
 if result is not null then perform public.ai_job_log(j,'scheduled','A new job run was queued.'); end if;
 return result;
end $$;
