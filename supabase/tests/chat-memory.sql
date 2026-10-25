begin;
create temporary table chat_test_ids(label text primary key,id uuid not null default gen_random_uuid());
grant all on chat_test_ids to authenticated;
insert into chat_test_ids(label) values('owner'),('member'),('outsider'),('conversation'),('request'),('next');
insert into auth.users(id,email) select id,'chat-'||id||'@example.invalid' from chat_test_ids where label in ('owner','member','outsider');
set local role authenticated;
select set_config('request.jwt.claim.sub',(select id::text from chat_test_ids where label='owner'),true);
insert into chat_test_ids select 'org',public.create_workspace('Chat test');
reset role;
insert into chat_test_ids select 'agent',id from public.agents where organization_id=(select id from chat_test_ids where label='org') limit 1;
insert into public.organization_members select (select id from chat_test_ids where label='org'),id,'member' from chat_test_ids where label='member';
set local role authenticated;
insert into public.chat_conversations(id,organization_id,user_id,agent_id)
select (select id from chat_test_ids where label='conversation'),a.organization_id,(select id from chat_test_ids where label='owner'),a.id from public.agents a where a.organization_id=(select id from chat_test_ids where label='org');
do $$
declare c uuid; r uuid; n uuid;
begin
 select id into c from chat_test_ids where label='conversation';select id into r from chat_test_ids where label='request';select id into n from chat_test_ids where label='next';
 if public.claim_chat_turn(c,r,'Hello')<>'claimed' then raise exception 'Claim failed'; end if;
 if public.claim_chat_turn(c,r,'Hello')<>'busy' then raise exception 'Duplicate not blocked'; end if;
 if public.claim_chat_turn(c,n,'Another')<>'busy' then raise exception 'Concurrent turn not blocked'; end if;
 perform public.finish_chat_turn(c,r,'Hello from Gemini','gemini-2.5-flash',10,20,30);
 if public.claim_chat_turn(c,r,'Hello')<>'complete' then raise exception 'Replay not detected'; end if;
 if (select count(*) from public.chat_messages where conversation_id=c)<>2 then raise exception 'Duplicate messages'; end if;
 begin perform public.claim_chat_turn(c,r,'Changed');raise exception 'Request input collision accepted';exception when invalid_parameter_value then null;end;
 if public.claim_chat_turn(c,n,'Next')<>'claimed' then raise exception 'New turn failed'; end if;
 perform public.finish_chat_turn(c,n);
 if public.claim_chat_turn(c,n,'Next')<>'claimed' then raise exception 'Retry failed'; end if;
 perform public.finish_chat_turn(c,n,'Recovered');
end $$;
select set_config('request.jwt.claim.sub',(select id::text from chat_test_ids where label='member'),true);
do $$ begin
 if exists(select 1 from public.chat_conversations) or exists(select 1 from public.chat_messages) then raise exception 'Same workspace private chat exposed'; end if;
 begin perform public.claim_chat_turn((select id from chat_test_ids where label='conversation'),gen_random_uuid(),'Hijack');raise exception 'Foreign chat mutation accepted';exception when no_data_found then null;end;
end $$;
select set_config('request.jwt.claim.sub',(select id::text from chat_test_ids where label='outsider'),true);
do $$ begin
 if exists(select 1 from public.chat_conversations) or exists(select 1 from public.chat_messages) then raise exception 'Other workspace exposed'; end if;
 begin
 insert into public.chat_conversations(id,organization_id,user_id,agent_id) values(gen_random_uuid(),(select id from chat_test_ids where label='org'),auth.uid(),(select id from chat_test_ids where label='agent'));
 raise exception 'Foreign workspace insert accepted';
 exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub',(select id::text from chat_test_ids where label='owner'),true);
delete from public.chat_conversations where id=(select id from chat_test_ids where label='conversation');
do $$ begin if exists(select 1 from public.chat_messages) then raise exception 'Delete did not cascade';end if;end $$;
rollback;
