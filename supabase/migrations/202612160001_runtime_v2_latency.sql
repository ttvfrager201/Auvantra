-- Fair bounded candidate window; no authority or lease rules change.
create or replace function public.rt_chat_jobs() returns table(org_id uuid,user_id uuid,id uuid) language sql security definer set search_path='' as $$
 select q.org_id,q.user_id,q.id from (
   select t.org_id,t.user_id,t.id,r.created_at,row_number() over(partition by t.org_id order by r.created_at,r.id) position
   from public.rt_chat_turns t join public.rt_runs r on (r.org_id,r.id)=(t.org_id,t.id)
   join public.rt_chat_flags f on f.org_id=t.org_id and f.enabled
   where r.status='queued' or (r.status='running' and r.lease_until<=clock_timestamp())
 ) q order by q.position,q.created_at,q.org_id limit 64
$$;
revoke all on function public.rt_chat_jobs() from public,anon,authenticated,rt_worker;
grant execute on function public.rt_chat_jobs() to service_role;

create or replace function public.rt_chat_publish() returns trigger language plpgsql set search_path='' as $$
declare t public.rt_chat_turns; msg text; evidence text; item record; cards jsonb; saved text; streamed text;
begin
 if new.conversation_id is null or new.status not in ('completed','partial','failed','blocked','waiting_reconnection','cancelled') or old.status=new.status then return null; end if;
 select * into t from public.rt_chat_turns where org_id=new.org_id and id=new.id;
 if not found then return null; end if;
 for item in select e.tool,e.toolkit,r.id,r.summary,r.provider_ref,r.created_at from public.rt_receipts r join public.rt_effects e on (e.org_id,e.id)=(r.org_id,r.effect_id)
   where e.org_id=t.org_id and e.run_id=t.id and e.status='succeeded' order by r.created_at,r.id loop
   insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','tool_result','receipt',
     jsonb_build_object('name',item.tool,'tool',item.tool,'toolkit',item.toolkit,'at',item.created_at,'successful',true,'preview',left(item.summary::text,1200))));
 end loop;
 for item in select * from public.rt_approvals where org_id=t.org_id and run_id=t.id and status='pending' and expires_at>now() and review is not null and length(review::text)<=16000 loop
   insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','tool_result','receipt',
     jsonb_build_object('name',item.review->>'tool','tool',item.review->>'tool','toolkit',item.review->>'toolkit','at',now(),'successful',false,'preview','Waiting for approval.',
     'approval',jsonb_build_object('token','rt:'||item.id||':'||item.action_hash,'arguments',item.review::text))));
 end loop;
 select string_agg(left(s.projection::text,12000),E'\n' order by s.finished_at,s.node_id) into evidence from public.rt_steps s
 where s.org_id=t.org_id and s.run_id=t.id and s.status='succeeded' and s.projection is not null
 and (s.kind in ('aggregate','select','filter','group','dedupe') or exists(select 1 from public.rt_effects e join public.rt_receipts r on (r.org_id,r.effect_id)=(e.org_id,e.id) where e.org_id=t.org_id and e.run_id=t.id and e.node_id=s.node_id and e.status='succeeded'));
 msg:=case when new.status='completed' then coalesce(t.answer,'Completed.')
 when new.status='blocked' and exists(select 1 from public.rt_approvals a where a.org_id=t.org_id and a.run_id=t.id and a.status='pending') then 'Waiting for approval.'
 when new.status='cancelled' then 'Cancelled.'
 when new.status='waiting_reconnection' then 'Waiting for reconnection.'
 else coalesce(t.answer,initcap(new.status)||'.') end;
 if new.verification->'failures' is not null and new.verification->'failures'<>'[]'::jsonb then
   insert into public.rt_events(org_id,run_id,type,data)
   select t.org_id,t.id,'verification_failed',jsonb_build_object('status',new.status,'failures',jsonb_agg(
     jsonb_build_object('criterion',left(failure->>'criterion',200),'reason',case
       when failure->>'reason' like 'Missing successful receipt for %' or failure->>'reason' like 'Receipt confirmation unavailable for %'
       then left(failure->>'reason',200) else 'Criterion did not match' end)))
   from jsonb_array_elements(new.verification->'failures') failure;
 end if;
 if new.status in ('completed','partial','failed','cancelled') then
   update public.rt_chat_turns set messages='[]',pending=null,diagnostics=null where org_id=t.org_id and id=t.id;
 end if;
 if evidence is not null and (t.answer is null or t.answer='Verified results.') then msg:=left(msg||E'\n'||evidence,19000); end if;
 select coalesce(string_agg(data->>'text','' order by id),'') into streamed from public.rt_events
 where org_id=t.org_id and run_id=t.id and type='chat' and data->>'provisional'='true';
 insert into public.rt_events(org_id,run_id,type,data) values(t.org_id,t.id,'chat',jsonb_build_object('type','delta','text',
 case when left(msg,length(streamed))=streamed then substr(msg,length(streamed)+1) else E'\n'||msg end)),
 (t.org_id,t.id,'chat','{"type":"done"}'::jsonb);
 select jsonb_agg(card order by sequence) into cards from (select distinct on (data->'receipt'->>'tool',data->'receipt'->>'at') id sequence,data->'receipt' card
 from public.rt_events where org_id=t.org_id and run_id=t.id and type='chat' and data->>'type'='tool_result'
 order by data->'receipt'->>'tool',data->'receipt'->>'at',id desc limit 12) selected;
 saved:=case when cards is null then msg else E'[agentos-message-v1]\n'||jsonb_build_object('text',msg,'apps','[]'::jsonb,'receipts',cards)::text end;
 if length(saved)>24000 then saved:=msg; end if;
 insert into public.chat_messages(conversation_id,request_id,role,content) values(t.conversation_id,t.request_id,'assistant',saved)
 on conflict(conversation_id,request_id,role) do update set content=excluded.content;
 update public.chat_conversations set updated_at=now(),pending_request=null,lease_until=null where organization_id=t.org_id and id=t.conversation_id and pending_request=t.request_id;
 return null;
end $$;
