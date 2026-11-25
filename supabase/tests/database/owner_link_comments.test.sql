-- The owner's unified discussion and per-person handoffs. Link originals
-- remain a human-only public discussion; agent answers never join it.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.u(n integer) returns uuid language sql immutable as $$
  select ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.p() returns uuid language sql immutable as $$
  select 'a0000000-0000-4000-8000-000000000001'::uuid
$$;
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('f0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.t(n integer) returns uuid language sql immutable as $$
  select ('c0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.c(n integer) returns uuid language sql immutable as $$
  select ('d0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.act(n integer, agent boolean default false, anonymous boolean default false)
returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', pg_temp.u(n), 'role', 'authenticated', 'is_anonymous', anonymous)
    || case when agent then '{"client_id":"a9000000-0000-4000-8000-000000000001"}'::jsonb else '{}'::jsonb end)::text, true)
$$;
create temp table handoff_state(key text primary key, value jsonb);
grant all on table handoff_state to authenticated, anon;
create function pg_temp.token(key text default 'first') returns text language sql as $$
  select value ->> 'token' from pg_temp.handoff_state where handoff_state.key = token.key
$$;
create function pg_temp.listed(n integer) returns jsonb language sql as $$
  select t from jsonb_array_elements(public.list_comments(pg_temp.p()) -> 'threads') t
  where t ->> 'id' = pg_temp.t(n)::text
$$;
create function pg_temp.asked(since bigint default null) returns uuid[] language sql as $$
  select coalesce(array_agg((t ->> 'id')::uuid order by t ->> 'id'), '{}')
  from jsonb_array_elements(public.list_comments(pg_temp.p(), null, true, since) -> 'threads') t
$$;

-- New private state has RLS and no direct API access, including by owners.
select ok((select bool_and(relrowsecurity) from pg_class where oid in (
  'private.comment_agent_asks'::regclass, 'private.link_comment_answers'::regclass
)), 'Handoffs and private link answers both enable RLS');
select table_privs_are('private', 'comment_agent_asks', 'authenticated', array[]::text[], 'Accounts cannot select raw handoffs');
select table_privs_are('private', 'comment_agent_asks', 'anon', array[]::text[], 'Anonymous visitors cannot select raw handoffs');
select table_privs_are('private', 'link_comment_answers', 'authenticated', array[]::text[], 'Accounts cannot select raw private answers');
select table_privs_are('private', 'link_comment_answers', 'anon', array[]::text[], 'Anonymous visitors cannot select raw private answers');
select ok(exists (select 1 from pg_policies where schemaname = 'private' and tablename = 'comment_agent_asks'), 'Handoffs declare a policy');
select ok(exists (select 1 from pg_policies where schemaname = 'private' and tablename = 'link_comment_answers'), 'Private answers declare a policy');
select function_privs_are('public', 'answer_link_comment', array['uuid','uuid','text','bigint'], 'authenticated', array['EXECUTE'], 'Account sessions can reach the checked private answer function');
select function_privs_are('public', 'answer_link_comment', array['uuid','uuid','text','bigint'], 'anon', array[]::text[], 'Anonymous visitors cannot answer link handoffs');
select ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('answer_link_comment','set_comment_ask_agent') and p.prosecdef),
  'Exposed handoff functions are security invoker wrappers');
select ok(not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname in ('comment_agent_ask_json','owner_link_thread_json','link_comment_answer_json','refuse_link_thread_write')
    and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute'))),
  'Projection helpers cannot be called outside their checked readers');

-- 1 owner, 2 editor, 3 commenter/reviewer, 4 viewer, 5 pending invitation,
-- 6 unrelated account, 7 external link reviewer, 8 future owner.
insert into auth.users(id,email,raw_user_meta_data)
select pg_temp.u(n), 'person' || n || '@example.com',
  jsonb_build_object('display_name', case when n = 7 then 'private-reviewer@example.com' else 'Person ' || n end)
from generate_series(1,8) n;
insert into auth.oauth_clients(id,registration_type,redirect_uris,grant_types,client_name,token_endpoint_auth_method,client_type)
values ('a9000000-0000-4000-8000-000000000001','dynamic','https://agent.example/callback','authorization_code','Review agent','none','public');
insert into public.projects(id,owner_id,title,revision) values(pg_temp.p(),pg_temp.u(1),'Review project',10);
insert into public.project_members(project_id,user_id,role,accepted_at) values
  (pg_temp.p(),pg_temp.u(2),'editor',now()),
  (pg_temp.p(),pg_temp.u(3),'commenter',now()),
  (pg_temp.p(),pg_temp.u(4),'viewer',now()),
  (pg_temp.p(),pg_temp.u(5),'commenter',null),
  (pg_temp.p(),pg_temp.u(8),'editor',now());
insert into public.project_files(id,project_id,path,content,version) values
  (pg_temp.f(1),pg_temp.p(),'script.md',E'# Script\n\nWords to review.',10),
  (pg_temp.f(2),pg_temp.p(),'other.md','# Other',9);
insert into public.file_versions(file_id,project_id,version,path,content,author_id,mutation_id)
select id,project_id,version,path,content,pg_temp.u(1),gen_random_uuid() from public.project_files where project_id=pg_temp.p();

set local role authenticated;
select pg_temp.act(1);
insert into pg_temp.handoff_state values('first',public.set_file_share(pg_temp.p(),pg_temp.f(1),true));
select pg_temp.act(3);
select lives_ok($$select public.add_comment(pg_temp.p(),pg_temp.t(1),pg_temp.f(1),10,'{"kind":"document"}','Keep the reviewer words')$$,
  'A commenter starts the project thread');
select pg_temp.act(7);
select lives_ok($$select public.add_file_share_comment(pg_temp.token(),pg_temp.t(2),pg_temp.c(2),10,
  '{"kind":"section","quote":{"type":"TextQuoteSelector","exact":"# Script","prefix":"","suffix":"\n\nWords to review."},"position":{"type":"TextPositionSelector","start":0,"end":8}}',
  'Make this introduction clearer')$$,'An external reviewer starts a link thread');

select pg_temp.act(1);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),2,'The owner lists project and link threads together');
select is(pg_temp.listed(1)->>'source','project','The project thread is labelled');
select is(pg_temp.listed(2)->>'source','link','The link thread is labelled');
select is(pg_temp.listed(2)->>'retired_link','false','An active link is not retired');
select is(pg_temp.listed(2)#>>'{anchor,quote,exact}','# Script','Link anchors retain the exact heading quote');
select is(pg_temp.listed(2)#>'{comments,0,author,email}','null'::jsonb,'Owner reads preserve the public author projection');
select is(pg_temp.listed(2)#>>'{comments,0,author,name}','Guest','Owner reads cannot expose an email-shaped public name');
select is(pg_temp.listed(2)#>>'{comments,0,author,user_id}',pg_temp.u(7)::text,'The public author account id remains available');
select ok(not (pg_temp.listed(2) ? 'token'),'The owner discussion projection does not contain a capability token');
select is(jsonb_array_length(public.list_comments(pg_temp.p(),pg_temp.f(1))->'threads'),2,'File filtering keeps both sources on the requested file');
select is(jsonb_array_length(public.list_comments(pg_temp.p(),pg_temp.f(2))->'threads'),0,'File filtering never includes another file discussions');
select pg_temp.act(1,true);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),2,'An agent acting for the owner reads both sources without a token');
select throws_ok($$select * from private.comment_agent_asks$$,'42501',null,'Owner agents cannot bypass the handoff projection');
select throws_ok($$select * from private.link_comment_answers$$,'42501',null,'Owner agents cannot enumerate private answers directly');

select pg_temp.act(2);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),1,'An editor gets only project threads');
select pg_temp.act(2,true);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),1,'An editor agent gets only project threads');
select pg_temp.act(3);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),1,'A commenter gets only project threads');
select pg_temp.act(4);
select is(jsonb_array_length(public.list_comments(pg_temp.p())->'threads'),1,'A viewer gets only project threads');
select pg_temp.act(5);
select throws_ok($$select public.list_comments(pg_temp.p())$$,'42501',null,'An unaccepted invitation adds no read access');
select pg_temp.act(6);
select throws_ok($$select public.list_comments(pg_temp.p())$$,'42501',null,'An unrelated account gets no project or link threads');
select pg_temp.act(7);
select throws_ok($$select public.list_comments(pg_temp.p())$$,'42501',null,'A link author gains no project access');
set local role anon;
set local request.jwt.claims to '{}';
select throws_ok($$select public.list_comments(pg_temp.p())$$,'42501',null,'An anonymous token holder cannot list private project discussion');
insert into pg_temp.handoff_state values('public_before',public.list_file_share_comments(pg_temp.token()));

-- Every participant hands the same project thread to their own agents, with
-- their own note. Changing or withdrawing one request never changes another.
set local role authenticated;
select pg_temp.act(1);
select set_config('test.handoff_cursor',public.list_comments(pg_temp.p(),null,true)->>'revision',true);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Use the document own words')$$,
  'The owner can ask about a reviewer project thread with a note');
select is(pg_temp.listed(1)#>>'{agent_ask,note}','Use the document own words','The handoff note is returned');
select is(pg_temp.listed(1)#>>'{agent_ask,asked_by,user_id}',pg_temp.u(1)::text,'The handoff identifies its asker');
select is(pg_temp.asked(current_setting('test.handoff_cursor')::bigint),array[pg_temp.t(1)],'A new handoff is returned after the previous cursor');
select is(pg_temp.listed(1)#>>'{comments,0,body}','Keep the reviewer words','Handing a thread to an agent leaves the reviewer words untouched');
select set_config('test.handoff_cursor',public.list_comments(pg_temp.p(),null,true)->>'revision',true);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Make only the first change')$$,'The asker can update the instruction');
select is(pg_temp.asked(current_setting('test.handoff_cursor')::bigint),array[pg_temp.t(1)],'An updated note appears after the cursor');
select set_config('test.handoff_cursor',public.list_comments(pg_temp.p(),null,true)->>'revision',true);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Make only the first change')$$,'Retrying an unchanged request is safe');
select is(pg_temp.asked(current_setting('test.handoff_cursor')::bigint),'{}'::uuid[],'An unchanged instruction does not advance the request cursor');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,repeat('n',2001))$$,'22023',null,'Handoff notes are bounded');

select pg_temp.act(2);
select is(pg_temp.listed(1)->>'ask_agent','false','Other commenters do not inherit the owner handoff');
select is(pg_temp.listed(1)->'agent_ask','null'::jsonb,'The owner private instruction is not exposed to other commenters');
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'My separate instruction')$$,'An editor can ask about another person thread');
select pg_temp.act(3);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Also check the examples')$$,'A commenter can make their own request');
select pg_temp.act(1);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),false)$$,'The owner withdraws only their own request');
select is(pg_temp.asked(),'{}'::uuid[],'The withdrawn request leaves the owner agent queue');
select pg_temp.act(2,true);
select is(pg_temp.asked(),array[pg_temp.t(1)],'The editor agent still sees the editor request');
select is(pg_temp.listed(1)#>>'{agent_ask,note}','My separate instruction','The editor agent sees the editor own instruction');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Loop')$$,'42501',null,'An agent cannot ask another agent');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),false)$$,'42501',null,'An agent cannot withdraw its person request');
select pg_temp.act(4);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true)$$,'42501',null,'A viewer cannot ask an agent');
select pg_temp.act(5);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true)$$,'42501',null,'An invitation without acceptance cannot ask');
select pg_temp.act(6);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true)$$,'42501',null,'An unrelated account cannot ask');
select pg_temp.act(1,false,true);
select throws_ok($$select public.list_comments(pg_temp.p())$$,'42501',null,'An anonymous sign-in receives no owner-private discussion access');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true)$$,'42501',null,'An anonymous sign-in cannot create an agent request');
set local role anon;
set local request.jwt.claims to '{}';
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true)$$,'42501',null,'Anonymous callers cannot ask');

-- New link requests are owner-only. Their explicit answer path accepts the
-- owner's agent and produces no public comments, notes or resolution changes.
set local role authenticated;
select pg_temp.act(2);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true,'Take this')$$,'42501',null,'An editor cannot hand off a link thread');
select pg_temp.act(7);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true,'Take this')$$,'42501',null,'A public link author cannot create a project handoff');
select pg_temp.act(1,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Premature answer',10)$$,'42501',null,'The owner agent needs an active handoff before answering');
select throws_like($$select public.reply_comment(pg_temp.t(2),pg_temp.c(4),'Public reply',10)$$,
  'Link threads are read only here.%signed-in people%shared page%', 'The project reply route explains why a link thread cannot receive public agent replies');
select throws_like($$select public.resolve_comment(pg_temp.t(2))$$,
  'Link threads are read only here.%signed-in people%shared page%', 'The project resolve route explains why a person must use the shared page');
select pg_temp.act(1);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true,'Take this but keep it short')$$,'The owner can hand a link thread to their agent');
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Person as agent',10)$$,'42501',null,'The dedicated private answer route requires an OAuth agent');
select pg_temp.act(2,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Member answer',10)$$,'42501',null,'A member agent cannot answer the owner link handoff');
select pg_temp.act(6,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Outsider answer',10)$$,'42501',null,'An unrelated agent cannot answer');
select pg_temp.act(1,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Wrong file version',9)$$,'22023',null,'A private answer cannot link another file version');
select pg_temp.act(1,true,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Anonymous agent answer',10)$$,'42501',null,'An anonymous sign-in cannot answer a private handoff');
select pg_temp.act(1,true);
select lives_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Changed the introduction in version 10.',10)$$,'The owner agent answers privately with a saved version');
select lives_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(3),'Retry must not rewrite this.',10)$$,'Private answer ids deduplicate retries');
select is(jsonb_array_length(pg_temp.listed(2)->'private_answers'),1,'A retry adds only one private answer');
select is(pg_temp.listed(2)#>>'{private_answers,0,body}','Changed the introduction in version 10.','A retry never rewrites an agent answer');
select is(pg_temp.listed(2)#>>'{private_answers,0,via_agent}','true','A private answer identifies the agent');
select is(pg_temp.listed(2)#>>'{private_answers,0,file_version}','10','A private answer links the saved file version');
select is(jsonb_array_length(pg_temp.listed(2)->'comments'),1,'The public reviewer original remains separate');
select pg_temp.act(1);
select is(jsonb_array_length(pg_temp.listed(2)->'private_answers'),1,'The owner sees the private answer in their discussion');
select pg_temp.act(2);
select is(pg_temp.listed(2),null::jsonb,'Members cannot see the private answer by enumerating link threads');
set local role anon;
set local request.jwt.claims to '{}';
select is(public.list_file_share_comments(pg_temp.token()),(select value from pg_temp.handoff_state where key='public_before'),
  'The public discussion is byte-for-byte unchanged by the private handoff and answer');
select ok(public.list_file_share_comments(pg_temp.token())::text not like '%Take this%' and
  public.list_file_share_comments(pg_temp.token())::text not like '%Changed the introduction%',
  'Neither the owner instruction nor the agent answer reaches the shared page');

-- Every original public mutation still refuses OAuth sessions, owner included.
set local role authenticated;
select pg_temp.act(1,true);
select throws_ok($$select public.add_file_share_comment(pg_temp.token(),pg_temp.t(9),pg_temp.c(9),10,'{"kind":"document"}','Agent post')$$,'42501',null,'Owner agents cannot post public comments');
select throws_ok($$select public.reply_file_share_comment(pg_temp.token(),pg_temp.t(2),pg_temp.c(9),'Agent reply')$$,'42501',null,'Owner agents cannot reply publicly');
select throws_ok($$select public.edit_file_share_comment(pg_temp.token(),pg_temp.c(2),'Rewrite reviewer')$$,'42501',null,'Owner agents cannot edit public comments');
select throws_ok($$select public.resolve_file_share_thread(pg_temp.token(),pg_temp.t(2),true)$$,'42501',null,'Owner agents cannot resolve public threads');
select throws_ok($$select public.delete_file_share_comment(pg_temp.token(),pg_temp.c(2))$$,'42501',null,'Owner agents cannot delete public comments');

select pg_temp.act(1);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(2),false)$$,'The owner can withdraw a link handoff');
select pg_temp.act(1,true);
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(5),'After withdrawal',10)$$,'42501',null,'A withdrawn handoff refuses new private answers');
select pg_temp.act(1);
select lives_ok($$select public.resolve_file_share_thread(pg_temp.token(),pg_temp.t(2),true)$$,'A person still moderates the public thread on the link');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true)$$,'55000',null,'A resolved link thread cannot receive a new handoff');
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(2),false)$$,'A resolved link thread still allows withdrawal');
select lives_ok($$select public.resolve_file_share_thread(pg_temp.token(),pg_temp.t(2),false)$$,'The owner reopens it as a person');

-- Retired links keep their original discussion for the owner, without making
-- it visible on a replacement URL or reviving an old token.
insert into pg_temp.handoff_state values('second',public.set_file_share(pg_temp.p(),pg_temp.f(1),true,true));
select isnt((select value->>'id' from pg_temp.handoff_state where key='second'),
  (select value->>'id' from pg_temp.handoff_state where key='first'),'Replacement has a new discussion identity');
select is(pg_temp.listed(2)->>'retired_link','true','The old discussion is labelled as retired');
select is(jsonb_array_length(public.list_file_share_comments(pg_temp.token('second'))->'threads'),0,'The replacement URL starts with its own discussion');
select throws_ok($$select public.list_file_share_comments(pg_temp.token())$$,'42501',null,'The retired token no longer reads discussion');
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true,'Review the retained feedback')$$,'The owner can hand off retained retired feedback');
select pg_temp.act(1,true);
select lives_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(6),'Private follow-up on retired feedback.',10)$$,'The owner agent can answer a retired-link handoff privately');
select is(jsonb_array_length(pg_temp.listed(2)->'private_answers'),2,'Retired discussion retains its earlier private answers');
select pg_temp.act(1);
select lives_ok($$select public.set_file_share(pg_temp.p(),pg_temp.f(1),false)$$,'A person can disable the replacement');
select is(pg_temp.listed(2)->>'retired_link','true','Disabling the current URL leaves the earlier retired discussion readable');

-- A resolved project thread also refuses a new request, but does not block
-- its asker from withdrawing an old one.
select lives_ok($$select public.resolve_comment(pg_temp.t(1))$$,'A person resolves the project thread');
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'Already resolved')$$,'55000',null,'Only open project threads can be handed to an agent');
select pg_temp.act(2);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(1),false)$$,'An asker can withdraw after resolution');
select pg_temp.act(1);
select lives_ok($$select public.reopen_comment(pg_temp.t(1))$$,'A person can reopen the project thread');

-- Rechecking present access prevents old requests from surviving loss of
-- comment access and keeps owner-only link data tied to the current owner.
reset role;
update public.project_members set role='viewer' where project_id=pg_temp.p() and user_id=pg_temp.u(3);
set local role authenticated;
select pg_temp.act(3,true);
select is(pg_temp.asked(),'{}'::uuid[],'A downgraded commenter agent gets no actionable requests');
select pg_temp.act(3);
select throws_ok($$select public.set_comment_ask_agent(pg_temp.t(1),true,'After downgrade')$$,'42501',null,'A downgraded commenter cannot request work');
reset role;
delete from public.project_members where project_id=pg_temp.p() and user_id=pg_temp.u(3);
set local role authenticated;
select pg_temp.act(3,true);
select throws_ok($$select public.list_comments(pg_temp.p(),null,true)$$,'42501',null,'A removed member agent cannot use an old request to read the project');
reset role;
update public.projects set owner_id=pg_temp.u(8) where id=pg_temp.p();
insert into public.project_members(project_id,user_id,role,accepted_at) values(pg_temp.p(),pg_temp.u(1),'editor',now());
set local role authenticated;
select pg_temp.act(1,true);
select is(pg_temp.listed(2),null::jsonb,'A former owner agent loses link discussion even while remaining an editor');
select throws_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(7),'Old owner answer',10)$$,'42501',null,'A former owner agent cannot answer its old link handoff');
select pg_temp.act(8,true);
select is(pg_temp.listed(2)->>'source','link','The new owner agent can read the retained link discussion');
select is(jsonb_array_length(pg_temp.listed(2)->'private_answers'),2,'Private answers remain project data readable by the current owner');
select is(pg_temp.asked(),'{}'::uuid[],'The new owner does not inherit the former owner requests');
select pg_temp.act(8);
select lives_ok($$select public.set_comment_ask_agent(pg_temp.t(2),true,'Continue the review')$$,'The new owner may make their own link handoff');
select pg_temp.act(8,true);
select lives_ok($$select public.answer_link_comment(pg_temp.t(2),pg_temp.c(8),'New owner private answer.',10)$$,'The new owner agent can answer the new owner request');

reset role;
select * from finish();
rollback;
