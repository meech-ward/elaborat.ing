-- Who has a note open and who is typing: identity from the token, leases that
-- end, and no way to see or dismiss people in someone else's project.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function pg_temp.actor(n int) returns uuid language sql immutable as $$ select ('81000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '82000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.file_id() returns uuid language sql security definer as $$
  select id from public.project_files where project_id = pg_temp.project() and path = 'presence.md'
$$;
create function pg_temp.act(n int, client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', pg_temp.actor(n), 'role', 'authenticated', 'client_id', client))::text, true)
$$;
create function pg_temp.peers() returns jsonb language sql as $$ select public.read_live_note_presence(pg_temp.project(), pg_temp.file_id()) $$;
create function pg_temp.touch(peer uuid, activity text) returns jsonb language sql as $$
  select public.touch_live_note_presence(pg_temp.project(), pg_temp.file_id(), peer, activity)
$$;
create function pg_temp.refused(n int, query text, code text, what text) returns text language plpgsql as $$
begin
  perform pg_temp.act(n);
  return throws_ok(query, code, null, what);
end;
$$;
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.actor(n), 'presence' || n || '@example.test', case when n = 2 then '{}'::jsonb else jsonb_build_object('display_name', 'Person ' || n) end
from generate_series(1, 5) n;
insert into public.projects (id, owner_id, title) values (pg_temp.project(), pg_temp.actor(1), 'Presence');
insert into public.project_members (project_id, user_id, role, accepted_at) values
  (pg_temp.project(), pg_temp.actor(2), 'editor', now()), (pg_temp.project(), pg_temp.actor(3), 'viewer', now()), (pg_temp.project(), pg_temp.actor(4), 'editor', null);

select table_privs_are('private', 'live_note_presence', r, array[]::text[], r || ' cannot touch presence rows') from unnest(array['anon', 'authenticated', 'service_role']) r;
select function_privs_are('public', 'read_live_note_presence', array['uuid', 'uuid'], 'anon', array[]::text[], 'Presence is not public');
select function_privs_are('public', 'touch_live_note_presence', array['uuid', 'uuid', 'uuid', 'text'], 'anon', array[]::text[], 'Anonymous callers cannot announce activity');

set local role authenticated;
select pg_temp.act(1);
select public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"presence.md","content":"Original"}]');
select is(pg_temp.peers(), '[]'::jsonb, 'Nobody is there at first');
select is(pg_temp.touch(pg_temp.actor(1), 'editing') -> 0 ->> 'actor_id', pg_temp.actor(1)::text, 'Identity comes from the token, and a note needs no room for it');
select is(pg_temp.peers() -> 0 ->> 'name', 'Person 1', 'It shows the account''s name');
select is(pg_temp.peers() -> 0 ->> 'editing', 'true', 'Typing is distinct from viewing');
select is(pg_temp.peers() -> 0 ->> 'via_agent', 'false', 'A person is not shown as an agent');
select is((select count(*) from public.file_versions where file_id = pg_temp.file_id()), 1::bigint, 'Activity adds no versions');
select pg_temp.act(2);
select is(jsonb_array_length(pg_temp.touch(pg_temp.actor(1), 'viewing')), 2, 'Using someone''s peer id does not replace them');
select ok(not exists (select 1 from jsonb_array_elements(pg_temp.peers()) p where p ->> 'name' like '%@%'), 'Someone without a name is not shown by address');
select pg_temp.act(3);
select is(jsonb_array_length(pg_temp.peers()), 2, 'Viewers see who is there');
select throws_ok($$select pg_temp.touch(pg_temp.actor(3), 'editing')$$, '42501', null, 'A viewer cannot show as typing');
select lives_ok($$select pg_temp.touch(pg_temp.actor(3), 'viewing')$$, 'A viewer shows as viewing');
select pg_temp.refused(n, 'select pg_temp.peers()', '42501', 'Person ' || n || ', who is not in the project, sees nobody') from unnest(array[4, 5]) n;
select throws_ok($$select pg_temp.touch(pg_temp.actor(1), 'left')$$, '42501', null, 'And dismisses nobody');
select pg_temp.act(1);
select throws_ok($$select pg_temp.touch(pg_temp.actor(1), 'invented')$$, '22023', null, 'Activity is one of three words');
select is(jsonb_array_length(pg_temp.touch(pg_temp.actor(1), 'left')), 2, 'Leaving removes only this copy');

-- One person with many copies, and leases that end.
select pg_temp.touch(gen_random_uuid(), 'viewing') from generate_series(1, 25);
select is((select count(*) from jsonb_array_elements(pg_temp.peers()) p where p ->> 'actor_id' = pg_temp.actor(1)::text), 20::bigint, 'A person has at most 20 copies of a note open here');
reset role;
delete from private.live_note_presence where actor_id = pg_temp.actor(1);
update private.live_note_presence set expires_at = now() - interval '1 second' where actor_id = pg_temp.actor(3);
update public.project_members set accepted_at = null where user_id = pg_temp.actor(2);
set local role authenticated;
select is(pg_temp.peers(), '[]'::jsonb, 'People who left, or were removed from the project, disappear');

-- Agents.
reset role;
delete from private.live_note_presence;
set local role authenticated;
select pg_temp.act(1, '84000000-0000-4000-8000-000000000001');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"presence.md","content":"By an agent","base_version":1}]') ->> 'status', 'saved', 'An agent saves a note nobody has open');
select is(pg_temp.peers(), '[]'::jsonb, 'Nobody is there to show it to');
select throws_ok(format('select pg_temp.touch(pg_temp.actor(1), %L)', activity), '42501', null, 'It cannot say itself that it is ' || activity)
from unnest(array['viewing', 'editing', 'left']) activity;
select pg_temp.act(1);
select pg_temp.touch(pg_temp.actor(1), 'viewing');
select pg_temp.act(1, '84000000-0000-4000-8000-000000000001');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"presence.md","content":"Again","base_version":2}]') ->> 'status', 'saved', 'It saves while the person has the note open');
select results_eq($$select p ->> 'editing' from jsonb_array_elements(pg_temp.peers()) p where p ->> 'via_agent' = 'true'$$, array['true'], 'They see the agent at work');
reset role;
update private.live_note_presence set editing_until = now() - interval '1 second';
set local role authenticated;
select is((select count(*) from jsonb_array_elements(pg_temp.peers()) p where p ->> 'editing' = 'true'), 0::bigint, 'Typing ends before the lease does');
reset role;
delete from private.live_note_presence where agent_client_id is null;
set local role authenticated;
select pg_temp.act(1, '84000000-0000-4000-8000-000000000001');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"presence.md","content":"Once more","base_version":3}]') ->> 'status', 'saved', 'The agent saves again after the person left');
select is((select count(*) from jsonb_array_elements(pg_temp.peers()) p where p ->> 'editing' = 'true'), 0::bigint, 'And is not shown for its own sake');
select ok(not has_function_privilege('authenticated', 'private.show_agent_activity(uuid[], uuid, text)', 'execute'), 'Only the database shows an agent''s work');
reset role;
select * from finish();
rollback;
