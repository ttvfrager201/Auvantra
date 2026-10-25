begin;
alter table public.agents add column description text not null default '';
alter table public.agents add column personality text not null default '';
alter table public.agents add column responsibilities text[] not null default '{}';
update public.agents set
 description=case template when 'Supervisor' then 'Helps plan and coordinate your AI workforce.' when 'Sales' then 'Helps qualify leads and draft customer outreach.' else 'Helps organize appointments and scheduling.' end,
 personality=case template when 'Supervisor' then 'Natural, professional, and organized.' when 'Sales' then 'Warm, helpful, and persuasive.' else 'Friendly, precise, and attentive.' end,
 responsibilities=case template when 'Supervisor' then array['Understand business goals','Plan automations','Recommend AI employees and connected applications','Organize tasks'] when 'Sales' then array['Qualify leads','Understand customer needs','Draft personalized outreach'] else array['Clarify scheduling needs','Organize appointments','Check time zones and explain calendar requirements'] end;

create table public.chat_conversations (
 id uuid primary key, organization_id uuid not null references public.organizations(id),
 user_id uuid not null references auth.users(id), agent_id uuid not null,
 title text not null default 'New conversation' check(length(title) between 1 and 100),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 pending_request uuid, lease_until timestamptz,
 foreign key(organization_id,agent_id) references public.agents(organization_id,id)
);
create table public.chat_messages (
 id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
 request_id uuid not null, role text not null check(role in ('user','assistant')),
 content text not null check(length(content) between 1 and 24000),
 model text, tokens_in integer check(tokens_in>=0), tokens_out integer check(tokens_out>=0), total_tokens integer check(total_tokens>=0),
 created_at timestamptz not null default now(), unique(conversation_id,request_id,role)
);
create index on public.chat_conversations(user_id,organization_id,updated_at desc);
create index on public.chat_messages(conversation_id,created_at);
alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
create policy own_conversations on public.chat_conversations for all to authenticated
 using(user_id=auth.uid() and public.is_org_member(organization_id))
 with check(user_id=auth.uid() and public.is_org_member(organization_id));
create policy own_messages on public.chat_messages for all to authenticated
 using(exists(select 1 from public.chat_conversations c where c.id=conversation_id))
 with check(exists(select 1 from public.chat_conversations c where c.id=conversation_id));
grant select,insert,update,delete on public.chat_conversations, public.chat_messages to authenticated;
-- A row lock serializes concurrent sends across server instances. A lease recovers crashed requests.
create function public.claim_chat_turn(p_conversation uuid,p_request uuid,p_input text) returns text
language plpgsql security invoker set search_path='' as $$
declare c public.chat_conversations; previous text;
begin
 select * into c from public.chat_conversations where id=p_conversation for update;
 if not found then raise exception 'Conversation not found' using errcode='P0002'; end if;
 select content into previous from public.chat_messages where conversation_id=c.id and request_id=p_request and role='user';
 if previous is not null and previous<>p_input then raise exception 'Request already used' using errcode='22023'; end if;
 if exists(select 1 from public.chat_messages where conversation_id=c.id and request_id=p_request and role='assistant') then return 'complete'; end if;
 if c.pending_request is not null and c.lease_until>now() then return 'busy'; end if;
 insert into public.chat_messages(conversation_id,request_id,role,content) values(c.id,p_request,'user',p_input) on conflict do nothing;
 update public.chat_conversations set pending_request=p_request,lease_until=now()+interval '90 seconds',updated_at=now() where id=c.id;
 return 'claimed';
end $$;
create function public.finish_chat_turn(p_conversation uuid,p_request uuid,p_content text default null,p_model text default null,p_in integer default null,p_out integer default null,p_total integer default null) returns void
language plpgsql security invoker set search_path='' as $$
declare c public.chat_conversations;
begin
 select * into c from public.chat_conversations where id=p_conversation for update;
 if not found or c.pending_request is distinct from p_request then raise exception 'Chat lease expired'; end if;
 if p_content is not null then
 insert into public.chat_messages(conversation_id,request_id,role,content,model,tokens_in,tokens_out,total_tokens)
 values(c.id,p_request,'assistant',p_content,p_model,p_in,p_out,p_total);
 end if;
 update public.chat_conversations set pending_request=null,lease_until=null,updated_at=now() where id=c.id;
end $$;
revoke all on function public.claim_chat_turn(uuid,uuid,text),public.finish_chat_turn(uuid,uuid,text,text,integer,integer,integer) from public;
grant execute on function public.claim_chat_turn(uuid,uuid,text),public.finish_chat_turn(uuid,uuid,text,text,integer,integer,integer) to authenticated;
commit;
