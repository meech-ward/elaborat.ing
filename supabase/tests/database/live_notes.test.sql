-- Live notes: the switch, who can do what, how typed text becomes versions,
-- and that every ordinary change to a live note works without losing text.
-- The live-notes function's own work with Yjs is tested in
-- supabase/functions/live-notes/liveNotes.test.ts; here its calls are made
-- directly, with the text a document would hold.
-- Run with the Supabase CLI: `supabase test db` (pgTAP). Everything happens in
-- one transaction that is rolled back at the end.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.person(who text) returns uuid language sql immutable as $$
  select (case who when 'owner' then '71000000-0000-4000-8000-000000000001'
    when 'editor' then '71000000-0000-4000-8000-000000000002'
    when 'viewer' then '71000000-0000-4000-8000-000000000003'
    when 'invited' then '71000000-0000-4000-8000-000000000004'
    when 'commenter' then '71000000-0000-4000-8000-000000000006'
    else '71000000-0000-4000-8000-000000000005' end)::uuid
$$;
create function pg_temp.act(who text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.person(who), 'role', 'authenticated')::text, true)
$$;
-- An agent acting for a person: the same person, with the agent's client id in the token.
create function pg_temp.act_as_agent(who text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.person(who), 'role', 'authenticated', 'client_id', '75000000-0000-4000-8000-000000000001')::text, true)
$$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '72000000-0000-4000-8000-000000000001'::uuid $$;
-- A note's id by its first path, so it stays the same through renames and deletes.
create function pg_temp.file_id(note text default 'note.md') returns uuid language sql security definer as $$
  select v.file_id from public.file_versions v
  where v.project_id = pg_temp.project() and v.path = note order by v.version limit 1
$$;
create function pg_temp.session(note text default 'note.md') returns uuid language sql security definer as $$
  select n.session_id from private.live_notes n where n.file_id = pg_temp.file_id(note)
$$;
create function pg_temp.save(changes jsonb) returns jsonb language sql as $$
  select public.save_files(pg_temp.project(), gen_random_uuid(), changes)
$$;
create function pg_temp.start(who text, source text, note text default 'note.md') returns boolean language sql as $$
  select public.start_live_note(pg_temp.project(), pg_temp.file_id(note), pg_temp.person(who), gen_random_uuid(), source, 'AA==')
$$;
-- What the function sends after `who` typed, or `agent` edited, and the note reads `source`.
create function pg_temp.typed(who text, expected bigint, source text, note text default 'note.md', mutation uuid default gen_random_uuid(),
  agent text default null, client bigint default null, take_in bigint default null, snapshot text default null)
returns jsonb language sql as $$
  select public.append_live_note(pg_temp.project(), pg_temp.file_id(note), pg_temp.session(note), pg_temp.person(who), agent, expected,
    mutation, repeat('a', 64), 'Typing', 'AQ==', source,
    array[coalesce(client, ('x' || left(md5(who || coalesce(agent, '')), 7))::bit(28)::bigint)], snapshot, take_in)
$$;
create function pg_temp.content(note text default 'note.md') returns text language sql security definer as $$
  select f.content from public.project_files f where f.id = pg_temp.file_id(note)
$$;
create function pg_temp.version(note text default 'note.md') returns bigint language sql security definer as $$
  select f.version from public.project_files f where f.id = pg_temp.file_id(note)
$$;
create function pg_temp.size_drift() returns bigint language sql security definer as $$
  select p.content_bytes - (
    select coalesce(sum(coalesce((f.asset ->> 'byte_length')::bigint, octet_length(coalesce(n.prepared_source, f.content)))), 0)
    from public.project_files f left join private.live_notes n on n.file_id = f.id and n.sequence > n.saved_sequence
    where f.project_id = p.id)
  from public.projects p where p.id = pg_temp.project()
$$;

create function pg_temp.refused(who text, query text, code text, what text) returns text language plpgsql as $$
begin
  perform pg_temp.act(who);
  return throws_ok(query, code, null, what);
end;
$$;
create function pg_temp.hears(who text) returns boolean language plpgsql as $$
begin
  perform pg_temp.act(who);
  return exists (select 1 from realtime.messages m where m.topic = realtime.topic());
end;
$$;

-- Nobody reaches the tables, and only the service passes checked updates.
select table_privs_are('private', t, r, array[]::text[], r || ' cannot touch ' || t)
from unnest(array['live_settings', 'live_notes', 'live_note_clients', 'live_note_updates']) t, unnest(array['anon', 'authenticated', 'service_role']) r;
select ok((select relrowsecurity from pg_class where oid = ('private.' || t)::regclass), 'Row-level security is enabled on ' || t)
from unnest(array['live_settings', 'live_notes', 'live_note_clients', 'live_note_updates']) t;
-- Who may run each function, in one list, so a new one has to be added here.
create function pg_temp.callable_by(who text) returns text[] language sql as $$
select coalesce(array_agg((n.nspname || '.' || p.proname) collate "C" order by (n.nspname || '.' || p.proname) collate "C"), '{}')
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private')
  and (p.proname ~ 'live' or p.proname in ('show_agent_activity', 'check_limit', 'count_limit', 'count_use'))
  and has_function_privilege(who, p.oid, 'execute')
$$;
select is(pg_temp.callable_by('anon'), array[]::text[], 'Anonymous callers can run nothing');
select is(pg_temp.callable_by('authenticated'), array[
  'private.can_hear_live_note', 'private.check_limit', 'private.read_live_note', 'private.read_live_note_presence', 'private.read_live_note_receipt',
  'private.save_live_note', 'private.touch_live_note_presence',
  'public.count_live_request', 'public.read_live_note', 'public.read_live_note_presence', 'public.read_live_note_receipt',
  'public.save_live_note', 'public.touch_live_note_presence'
], 'People and their agents can run only what checks who they are');
select is(pg_temp.callable_by('service_role'), array[
  'private.accept_live_suggestions', 'private.append_live_note', 'private.save_earlier_live_note', 'private.start_live_note',
  'public.accept_live_suggestions', 'public.append_live_note', 'public.save_earlier_live_note', 'public.start_live_note'
], 'The service passes on checked changes, and nothing else');
select is_empty($$select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ 'live' and p.prosecdef$$,
  'No function the Data API exposes runs with its owner''s rights');
select isnt_empty($$select 1 from cron.job where jobname = 'sweep-live-notes' and schedule = '* * * * *'$$, 'Rooms are swept every minute');

insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.person(who), who || '@live.example.test', jsonb_build_object('display_name', initcap(who))
from unnest(array['owner', 'editor', 'viewer', 'invited', 'commenter', 'other']) who;
insert into public.projects (id, owner_id, title) values (pg_temp.project(), pg_temp.person('owner'), 'Live tests');
insert into public.project_members (project_id, user_id, role, accepted_at) values
  (pg_temp.project(), pg_temp.person('editor'), 'editor', now()),
  (pg_temp.project(), pg_temp.person('viewer'), 'viewer', now()),
  (pg_temp.project(), pg_temp.person('commenter'), 'commenter', now()),
  (pg_temp.project(), pg_temp.person('invited'), 'editor', null);
set local role authenticated;
select pg_temp.act('owner');
select is(pg_temp.save('[{"op":"put","path":"note.md","content":"One.\nTwo.\n"},{"op":"put","path":"a.excalidraw","content":"{}"}]') ->> 'status', 'saved', 'A note to edit, and a drawing');

-- The switch.
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'enabled', 'false', 'Live editing is off without a setting');
set local role service_role;
select throws_ok($$select pg_temp.start('owner', E'One.\nTwo.\n')$$, 'PT409', null, 'No room starts while it is off');
reset role;
insert into private.live_settings (enabled, owners) values (true, array[pg_temp.person('other')])
on conflict (id) do update set enabled = true, owners = excluded.owners;
set local role authenticated;
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'enabled', 'false', 'It can be on for some owners only');
reset role;
insert into private.live_settings (enabled, owners) values (true, array[pg_temp.person('owner')])
on conflict (id) do update set enabled = true, owners = excluded.owners;
set local role authenticated;
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) - 'path', '{"enabled": true, "can_edit": true, "version": 1, "room": null}'::jsonb,
  'On for the owner of this project, with no room before the first edit');

-- Starting a room.
set local role service_role;
select throws_ok(format('select pg_temp.start(%L, %L)', who, E'One.\nTwo.\n'), '42501', null, who || ' cannot start a room')
from unnest(array['viewer', 'commenter', 'invited', 'other']) who;
select is(pg_temp.start('owner', 'Something else'), false, 'A room starts from the saved text only');
select is(pg_temp.start('owner', E'One.\nTwo.\n'), true, 'An editor starts a room');
select is(pg_temp.start('editor', E'One.\nTwo.\n'), false, 'Someone who starts one at the same time joins it');
select throws_ok($$select pg_temp.start('owner', '{}', 'a.excalidraw')$$, '22023', null, 'Drawings have no rooms');

-- Typing.
select is(pg_temp.typed('owner', 0, E'One, typed.\nTwo.\n', mutation => '74000000-0000-4000-8000-000000000001'),
  '{"status": "applied", "sequence": 1, "version": null}'::jsonb, 'A change is added');
select is(pg_temp.typed('editor', 0, 'Late') ->> 'status', 'retry', 'A change worked out from an older room is worked out again');
select is(pg_temp.typed('owner', 7, 'Anything', mutation => '74000000-0000-4000-8000-000000000001') ->> 'sequence', '1',
  'The same change sent again gets its first answer');
select throws_ok($$select pg_temp.typed('editor', 1, 'Mine', mutation => '74000000-0000-4000-8000-000000000001')$$, '22023', null,
  'Nobody gets the answer to another person''s change');
select throws_ok($$select pg_temp.typed('editor', 1, 'Forged', client => ('x' || left(md5('owner'), 7))::bit(28)::bigint)$$, 'PT409', null,
  'Nobody writes with another person''s client id');
select throws_ok(format('select pg_temp.typed(%L, 1, %L)', who, 'No'), '42501', null, who || ' cannot type')
from unnest(array['viewer', 'commenter', 'invited', 'other']) who;
reset role;
select is(pg_temp.content(), E'One.\nTwo.\n', 'Typing is not a version yet');
select is((select count(*) from public.file_versions where file_id = pg_temp.file_id()), 1::bigint, 'Keystrokes add no history');
select is(pg_temp.size_drift(), 0::bigint, 'The project''s size counts typed text at once');

-- Reading.
set local role authenticated;
select pg_temp.act('viewer');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) #>> '{room,operations,0,actor_name}', 'Owner', 'Readers see who changed it');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'can_edit', 'false', 'A viewer is told they only read');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.session(), 1) -> 'room' -> 'operations', '[]'::jsonb, 'Only what is new comes back');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.session(), 1) #>> '{room,snapshot}', null, 'And no document again');
select pg_temp.refused(who, format('select public.read_live_note(%L, %L)', pg_temp.project(), pg_temp.file_id()), '42501', who || ' cannot read a room')
from unnest(array['invited', 'other']) who;

-- A save made elsewhere.
select pg_temp.act('editor');
select is((pg_temp.save('[{"op":"put","path":"note.md","content":"Replaced","base_version":1}]') #> '{conflicts,0,current}') - 'id' - 'kind' - 'asset' - 'asset_id',
  '{"version": 2, "live": true, "content": "One, typed.\nTwo.\n"}'::jsonb, 'Saving over typed text is a conflict that holds that text');
reset role;
select results_eq($$select version, content, author_id from public.file_versions where file_id = pg_temp.file_id() order by version desc limit 1$$,
  format($$values (2::bigint, E'One, typed.\nTwo.\n', %L::uuid)$$, pg_temp.person('owner')), 'It became a version of whoever typed it');
set local role authenticated;
select is(pg_temp.save('[{"op":"put","path":"note.md","content":"Replaced","base_version":1},{"op":"put","path":"other.md","content":"Other"}]') ->> 'status',
  'conflict', 'A stale live note is a conflict like any other, not an error');
select is(pg_temp.save('[{"op":"put","path":"note.md","content":"One, typed.\nTwo, saved.\n","base_version":2},{"op":"put","path":"other.md","content":"Other"}]') ->> 'status',
  'saved', 'A save based on the newest text goes through with the other files beside it');
set local role service_role;
select is(pg_temp.typed('owner', 1, 'Anything') ->> 'status', 'behind', 'The room takes that save in first');
select is(pg_temp.typed('viewer', 1, 'Something else', take_in => 3) ->> 'status', 'retry', 'Only the saved text can be taken in');
select is(pg_temp.typed('viewer', 1, E'One, typed.\nTwo, saved.\n', take_in => 3, client => 77) ->> 'status', 'applied', 'Anyone in the project can take it in');
reset role;
select results_eq($$select actor_id from private.live_note_updates where file_id = pg_temp.file_id() and sequence = 2$$,
  format('values (%L::uuid)', pg_temp.person('editor')), 'It is credited to whoever saved it');
select is(pg_temp.size_drift(), 0::bigint, 'And is counted once');

-- Moving.
set local role service_role;
select is(pg_temp.typed('owner', 2, E'One, more.\nTwo, saved.\n') ->> 'status', 'applied', 'More is typed');
set local role authenticated;
select is(pg_temp.save('[{"op":"move","path":"note.md","to":"plans/note.md","base_version":3}]') ->> 'status', 'saved', 'A live note can be moved while someone types');
select is(pg_temp.content(), E'One, typed.\nTwo, saved.\n', 'Moving saves no typed text');
set local role service_role;
select is(pg_temp.typed('owner', 3, E'One, more and more.\nTwo, saved.\n') ->> 'status', 'applied', 'Typing goes on in the moved note');
set local role authenticated;
select is(pg_temp.save('[{"op":"move","path":"plans/note.md","to":"note.md","base_version":3}]') #>> '{conflicts,0,current,live}', 'true', 'A stale move is a conflict');
set local role service_role;
select is(pg_temp.typed('owner', 4, E'One, more and more.\nTwo, saved.\n', snapshot => 'BB==') ->> 'status', 'applied', 'A new snapshot takes over the updates so far');
set local role authenticated;
select pg_temp.act('viewer');
select is(jsonb_path_query_array(public.read_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.session(), 2), '$.room.operations[*].sequence'),
  '[3, 4, 5]'::jsonb, 'Someone who was away still learns who changed the note since');
select is(jsonb_path_query_array(public.read_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.session(), 2), '$.room.operations[*].update'),
  '[null, null, null]'::jsonb, 'With the document in place of the updates');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id()) -> 'room' -> 'operations', '[]'::jsonb, 'A first look gets the document alone');

-- Saving what was typed.
select pg_temp.act('viewer');
select is(public.save_live_note(pg_temp.project(), pg_temp.file_id()), '{"status": "saved", "version": 4}'::jsonb, 'A viewer learns the version and saves nothing');
select pg_temp.act('other');
select throws_ok(format('select public.save_live_note(%L, %L)', pg_temp.project(), pg_temp.file_id()), '42501', null, 'A stranger learns nothing');
select pg_temp.act('editor');
select is(public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', '5', 'An editor saves it as the next version');
select is(public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', '5', 'Saving again adds nothing');
select is(pg_temp.content(), E'One, more and more.\nTwo, saved.\n', 'The file holds what was typed');

-- An agent's edit.
set local role service_role;
select is(pg_temp.typed('editor', 5, E'One.\nTwo.\nThree.\n') ->> 'status', 'applied', 'A person types');
select is(pg_temp.typed('owner', 6, E'Agent.\nOne.\nTwo.\nThree.\n', agent => 'agent-1') ->> 'version', '7', 'An agent''s edit is saved at once');
reset role;
select results_eq($$select version, author_id, agent_client_id from public.file_versions where file_id = pg_temp.file_id() order by version desc limit 2$$,
  format($$values (7::bigint, %L::uuid, 'agent-1'), (6::bigint, %L::uuid, null)$$, pg_temp.person('owner'), pg_temp.person('editor')),
  'What people typed before it is a version of its own');

-- An agent's edit is a save of the person it acts for, and counts as one.
create function pg_temp.saves(who text) returns integer language sql security definer as $$
  select coalesce((select c.uses from private.limit_counters c where c.user_id = pg_temp.person(who) and c.name = 'saves_per_minute'), 0)
$$;
select set_config('test.saves', pg_temp.saves('owner')::text, true);
set local role service_role;
select is(pg_temp.typed('owner', 7, E'Agent, once more.\nOne.\nTwo.\nThree.\n', agent => 'agent-1') ->> 'version', '8', 'An agent edits again');
select is(pg_temp.typed('owner', 7, 'Late', agent => 'agent-1') ->> 'status', 'retry', 'Or is too late, and tries again');
select is(pg_temp.saves('owner'), current_setting('test.saves')::integer + 1, 'Only what was saved is counted');
select is(pg_temp.typed('owner', 8, E'Agent.\nOne.\nTwo.\nThree.\n') ->> 'status', 'applied', 'Typing is not a save');
select is(pg_temp.saves('owner'), current_setting('test.saves')::integer + 1, 'And counts when it becomes a version');
reset role;
update private.limit_counters set uses = 300 where user_id = pg_temp.person('owner') and name = 'saves_per_minute';
set local role service_role;
select throws_ok($$select pg_temp.typed('owner', 9, 'More', agent => 'agent-1')$$, 'PT429', null, 'Past the limit an agent''s edit is refused');
reset role;
select is_empty($$select 1 from private.live_note_updates where file_id = pg_temp.file_id() and sequence = 10$$, 'And nothing of it is kept');
delete from private.limit_counters;
set local role authenticated;
select is(public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', '9', 'What was typed is a version');

-- Deleting.
set local role service_role;
select is(pg_temp.typed('owner', 9, E'Agent.\nOne.\nTwo.\nThree.\nLate.\n') ->> 'status', 'applied', 'Someone types once more');
set local role authenticated;
select is(pg_temp.save('[{"op":"delete","path":"plans/note.md","base_version":9}]') #>> '{conflicts,0,current,version}', '10', 'A delete that would drop unseen text asks first');
select is(pg_temp.save('[{"op":"delete","path":"plans/note.md","base_version":10}]') ->> 'status', 'saved', 'Then it deletes');
reset role;
select results_eq($$select version, deleted, content from public.file_versions where file_id = pg_temp.file_id() order by version desc limit 2$$,
  $$values (11::bigint, true, null), (10::bigint, false, E'Agent.\nOne.\nTwo.\nThree.\nLate.\n')$$, 'Everything typed stays in its history');
select is_empty($$select 1 from private.live_notes where file_id = pg_temp.file_id()$$, 'Its room is gone');
select is(pg_temp.size_drift(), 0::bigint, 'The size is right after deleting');

-- Archiving, the switch and receipts, with a second note.
set local role authenticated;
select pg_temp.act('owner');
select is(pg_temp.save('[{"op":"put","path":"second.md","content":"A\n"}]') ->> 'status', 'saved', 'A second note');
set local role service_role;
select is(pg_temp.start('editor', E'A\n', 'second.md'), true, 'It has a room');
select is(pg_temp.typed('editor', 0, E'A typed\n', 'second.md', '74000000-0000-4000-8000-000000000002') ->> 'status', 'applied', 'Someone types in it');
set local role authenticated;
select lives_ok($$select public.archive_project(pg_temp.project())$$, 'The project is archived');
select is(pg_temp.content('second.md'), E'A typed\n', 'What was being typed is saved first');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('second.md')) ->> 'can_edit', 'false', 'Nobody edits an archived note');
select throws_ok($$select pg_temp.save('[{"op":"mkdir","path":"new"}]')$$, '55000', null, 'An archived project still answers as archived');
set local role service_role;
select throws_ok($$select pg_temp.typed('editor', 1, 'More', 'second.md')$$, '55000', null, 'Typing in it is refused as archived too');
set local role authenticated;
select lives_ok($$select public.unarchive_project(pg_temp.project())$$, 'And back');
reset role;
delete from private.live_notes;
update private.live_settings set enabled = false;
set local role authenticated;
select pg_temp.act('editor');
select is(public.read_live_note_receipt(pg_temp.project(), pg_temp.file_id('second.md'), '74000000-0000-4000-8000-000000000002', repeat('a', 64)) ->> 'status', 'applied',
  'A device still learns that its change arrived, without the room and while live editing is off');
select is(public.read_live_note_receipt(pg_temp.project(), pg_temp.file_id('second.md'), gen_random_uuid(), repeat('a', 64)), null, 'Or that it did not');
select pg_temp.act('owner');
select throws_ok($$select public.read_live_note_receipt(pg_temp.project(), pg_temp.file_id('second.md'), '74000000-0000-4000-8000-000000000002', repeat('a', 64))$$,
  '22023', null, 'Only its author gets the answer');
reset role;
update private.live_settings set enabled = true;

-- Access that ends.
set local role service_role;
select is(pg_temp.start('editor', E'A typed\n', 'second.md'), true, 'The note gets a new room with the first edit');
select is(pg_temp.typed('editor', 0, E'A typed again\n', 'second.md') ->> 'status', 'applied', 'Someone types');
reset role;
update public.project_members set accepted_at = null where project_id = pg_temp.project() and user_id = pg_temp.person('editor');
set local role service_role;
select throws_ok($$select pg_temp.typed('editor', 1, 'More', 'second.md')$$, '42501', null, 'A removed member is refused at the next change');
reset role;
update public.project_members set accepted_at = now() where project_id = pg_temp.project() and user_id = pg_temp.person('editor');

-- The sweep. A browser or agent that goes away leaves nothing unsaved.
select private.sweep_live_notes();
select is(pg_temp.content('second.md'), E'A typed\n', 'Text typed just now waits');
update private.live_notes set updated_at = now() - interval '31 seconds', last_actor_id = null;
select private.sweep_live_notes();
select is(pg_temp.content('second.md'), E'A typed again\n', 'Text nobody added to for half a minute is saved, also when its author''s account is gone');
insert into private.live_note_updates (file_id, session_id, sequence, mutation_id, request_hash, update_data, label, created_at) values
  (pg_temp.file_id('second.md'), gen_random_uuid(), 1, '74000000-0000-4000-8000-000000000003', repeat('a', 64), null, '', now() - interval '31 days'),
  (pg_temp.file_id('second.md'), pg_temp.session('second.md'), 90, '74000000-0000-4000-8000-000000000004', repeat('a', 64), 'AQ==', '', now() - interval '31 days');
insert into private.live_note_presence (file_id, actor_id, peer_id, editing_until, expires_at)
values (pg_temp.file_id('second.md'), pg_temp.person('owner'), gen_random_uuid(), now(), now() - interval '6 minutes');
select private.sweep_live_notes();
select results_eq($$select mutation_id from private.live_note_updates where created_at < now() - interval '30 days'$$,
  $$values ('74000000-0000-4000-8000-000000000004'::uuid)$$, 'Receipts go after 30 days, except updates an open room still needs');
select is_empty($$select 1 from private.live_note_presence$$, 'Presence that ended is removed');
select isnt_empty($$select 1 from private.live_notes$$, 'A room used lately stays');
update private.live_notes set updated_at = now() - interval '15 days';
select private.sweep_live_notes();
select is_empty($$select 1 from private.live_notes$$, 'A room unused for two weeks is folded away');
select is(pg_temp.content('second.md'), E'A typed again\n', 'The file already holds everything it did');

-- Turning live editing off and on again, with the statements of docs/live-notes.md.
create function pg_temp.new_note(note text, content text) returns text language sql as $$
  select pg_temp.act('owner');
  select pg_temp.save(jsonb_build_array(jsonb_build_object('op', 'put', 'path', note, 'content', content))) ->> 'status'
$$;
set local role authenticated;
select is(pg_temp.new_note(note, E'Start\n'), 'saved', note) from unnest(array['off1.md', 'off2.md']) note;
set local role service_role;
select is(pg_temp.start('editor', E'Start\n', note), true, note || ' has a room') from unnest(array['off1.md', 'off2.md']) note;
select is(pg_temp.typed('editor', 0, E'Start, typed\n', note) ->> 'status', 'applied', 'Someone types in ' || note) from unnest(array['off1.md', 'off2.md']) note;
reset role;
update private.live_settings set enabled = false;
set local role service_role;
select throws_ok($$select pg_temp.typed('editor', 1, 'More', 'off1.md')$$, 'PT409', 'Live editing is off for this project', 'Switched off, nothing more is added');
select throws_ok($$select pg_temp.start('editor', E'A typed again\n', 'second.md')$$, 'PT409', null, 'And no room starts');
set local role authenticated;
select pg_temp.act('editor');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('off1.md')) - 'version', '{"enabled": false, "can_edit": true, "path": "off1.md", "room": null}'::jsonb,
  'The app is told, and gets no room');
select is(pg_temp.save(format('[{"op":"put","path":"off1.md","content":"Mine","base_version":%s}]', pg_temp.version('off1.md'))::jsonb)
    #> '{conflicts,0,current}' ->> 'content', E'Start, typed\n', 'A save still saves what was typed first');
select is(pg_temp.save('[{"op":"put","path":"off1.md","content":"Mine"}]') #> '{conflicts,0,current}' ? 'live', false, 'But says nothing about live');
select is(pg_temp.save(format('[{"op":"put","path":"off1.md","content":"Mine","base_version":%s}]', pg_temp.version('off1.md'))::jsonb) ->> 'status', 'saved',
  'Then ordinary saving goes on');
reset role;
update private.live_notes set updated_at = now() - interval '31 seconds';
select private.sweep_live_notes();
select is(pg_temp.content('off2.md'), E'Start, typed\n', 'The sweep still saves what was typed');
insert into private.live_settings (enabled) values (true)
on conflict (id) do update set enabled = true, owners = null;
set local role service_role;
select is(pg_temp.typed('editor', 1, 'Mine, more', 'off1.md') ->> 'status', 'behind', 'Switched on again, for everyone this time, the room takes in what was saved meanwhile');
select is(pg_temp.typed('editor', 1, 'Mine', 'off1.md', take_in => pg_temp.version('off1.md'), client => 78) ->> 'status', 'applied', 'It does');
select is(pg_temp.typed('editor', 2, 'Mine, more', 'off1.md') ->> 'status', 'applied', 'And goes on where it was');
select is(pg_temp.typed('editor', 1, E'Start, typed on\n', 'off2.md') ->> 'status', 'applied', 'So does the other');
reset role;
select is(pg_temp.size_drift(), 0::bigint, 'The size is still right');

-- A room started again from the same text, for a document whose history is full.
create function pg_temp.restart(who text, session uuid, expected bigint, source text, note text) returns boolean language sql as $$
  select public.start_live_note(pg_temp.project(), pg_temp.file_id(note), pg_temp.person(who), gen_random_uuid(), source, 'AA==', session, expected)
$$;
set local role service_role;
select is(pg_temp.restart('editor', pg_temp.session('off2.md'), 1, E'Start, typed on\n', 'off2.md'), false, 'Not from an older look at it');
select is(pg_temp.restart('editor', gen_random_uuid(), 2, E'Start, typed on\n', 'off2.md'), false, 'Nor in place of another room');
select set_config('test.session', pg_temp.session('off2.md')::text, true);
select is(pg_temp.restart('editor', pg_temp.session('off2.md'), 2, 'Another text', 'off2.md'), false, 'Nor with another text');
select is(pg_temp.session('off2.md')::text, current_setting('test.session'), 'The room is still there then');
select is(pg_temp.restart('editor', pg_temp.session('off2.md'), 2, E'Start, typed on\n', 'off2.md'), true, 'It starts again from its own text');
reset role;
select is(pg_temp.content('off2.md'), E'Start, typed on\n', 'Which is a version first');
select isnt(pg_temp.session('off2.md')::text, current_setting('test.session'), 'As a new document');
set local role service_role;
select throws_ok(format('select public.append_live_note(%L, %L, %L, %L, null, 2, gen_random_uuid(), %L, %L, %L, %L, array[5]::bigint[])', pg_temp.project(),
  pg_temp.file_id('off2.md'), current_setting('test.session'), pg_temp.person('editor'), repeat('a', 64), '', 'AQ==', 'Late'), 'PT409', null,
  'Edits to the old document are refused, never mixed in');

-- An agent acting for a person cannot drop text that is in no version, or delete for good.
set local role authenticated;
select is(pg_temp.new_note('agent.md', E'Read by the agent\n'), 'saved', 'A note for an agent');
select set_config('test.read', pg_temp.version('agent.md')::text, true);
set local role service_role;
select is(pg_temp.start('editor', E'Read by the agent\n', 'agent.md'), true, 'With a room');
select is(pg_temp.typed('editor', 0, E'Typed by a person\n', 'agent.md') ->> 'status', 'applied', 'Someone types in it');
set local role authenticated;
select pg_temp.act_as_agent('owner');
select is(pg_temp.save(change) #>> '{conflicts,0,current,content}', E'Typed by a person\n', 'An agent''s ' || (change #>> '{0,op}') || ' of what it read is a conflict that holds the typed text')
from (values (format('[{"op":"delete","path":"agent.md","base_version":%s}]', current_setting('test.read'))::jsonb),
  (format('[{"op":"put","path":"agent.md","content":"All mine","base_version":%s}]', current_setting('test.read'))::jsonb),
  (format('[{"op":"move","path":"agent.md","to":"moved.md","content":"All mine","base_version":%s}]', current_setting('test.read'))::jsonb)) c(change);
select is(pg_temp.save(format('[{"op":"delete","path":"agent.md","base_version":%s}]', pg_temp.version('agent.md'))::jsonb) ->> 'status', 'saved', 'Having read it, the agent can delete the note');
reset role;
select isnt_empty($$select 1 from public.file_versions where file_id = pg_temp.file_id('agent.md') and content = E'Typed by a person\n' and author_id = pg_temp.person('editor') and agent_client_id is null$$,
  'The person''s text stays in the history as theirs');
set local role authenticated;
select throws_ok('select public.delete_project(pg_temp.project())', '42501', null, 'An agent cannot delete the project with its rooms');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('off2.md')) ->> 'can_edit', 'true', 'An agent reads as its person');
select pg_temp.act_as_agent('viewer');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('off2.md')) ->> 'can_edit', 'false', 'And can do no more than they can');
select pg_temp.act_as_agent('other');
select throws_ok($$select public.read_live_note(pg_temp.project(), pg_temp.file_id('off2.md'))$$, '42501', null, 'So a stranger''s agent reads nothing');

-- A file of another project is not reachable through a project one is in.
select pg_temp.act('other');
select public.create_project('72000000-0000-4000-8000-000000000002', 'Their own');
select throws_ok(format('select public.%s(%L, %L%s)', f, '72000000-0000-4000-8000-000000000002', pg_temp.file_id('off2.md'), rest), '42501', null, f || ' checks that the note is in the project')
from (values ('read_live_note', ''), ('save_live_note', ''), ('read_live_note_presence', ''), ('touch_live_note_presence', ', gen_random_uuid()'),
  ('read_live_note_receipt', ', gen_random_uuid(), repeat(''a'', 64)')) c(f, rest);
set local role service_role;
select throws_ok($$select public.start_live_note('72000000-0000-4000-8000-000000000002', pg_temp.file_id('second.md'), pg_temp.person('other'), gen_random_uuid(), 'A', 'AA==')$$,
  '42501', null, 'Nor can a room start through it');
select throws_ok($$select public.append_live_note('72000000-0000-4000-8000-000000000002', pg_temp.file_id('off2.md'), pg_temp.session('off2.md'), pg_temp.person('other'), null, 0, gen_random_uuid(), repeat('a', 64), '', 'AQ==', 'A', array[9]::bigint[])$$,
  'PT409', null, 'Nor an edit arrive');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(format('select public.%s', call), '42501', null, 'Someone who is not signed in cannot call ' || split_part(call, '(', 1))
from unnest(array['read_live_note(null, null)', 'save_live_note(null, null)', 'read_live_note_receipt(null, null, null, null)', 'count_live_request(1)',
  'read_live_note_presence(null, null)', 'touch_live_note_presence(null, null, null)']) call;

-- An image in a note's place.
reset role;
insert into public.image_assets (id, project_id, object_key, sha256, media_type, byte_length, width, height, created_by, preview_key, preview_type, preview_byte_length, state)
select '76000000-0000-4000-8000-000000000001', pg_temp.project(), k || 'original', repeat('b', 64), 'image/png', 128, 2, 3, pg_temp.person('owner'), k || 'preview', 'image/png', 64, 'ready'
from (values (pg_temp.project()::text || '/76000000-0000-4000-8000-000000000001/')) v(k);
set local role service_role;
select is(pg_temp.typed('editor', 0, E'Typed before the image\n', 'off2.md') ->> 'status', 'applied', 'Someone types once more');
set local role authenticated;
select pg_temp.act('owner');
select is(pg_temp.save(format('[{"op":"asset","path":"off2.md","asset_id":"76000000-0000-4000-8000-000000000001","base_version":%s}]', pg_temp.version('off2.md'))::jsonb) ->> 'status',
  'conflict', 'An image over typed text asks first');
select is(pg_temp.save(format('[{"op":"asset","path":"off2.md","asset_id":"76000000-0000-4000-8000-000000000001","base_version":%s}]', pg_temp.version('off2.md'))::jsonb) ->> 'status',
  'saved', 'Then it takes the note''s place');
reset role;
select is_empty($$select 1 from private.live_notes where file_id = pg_temp.file_id('off2.md')$$, 'And the room is gone');
select is(pg_temp.content('off2.md'), '', 'The file is an image');
select isnt_empty($$select 1 from public.file_versions where file_id = pg_temp.file_id('off2.md') and content = E'Typed before the image\n'$$, 'The typed text stays in its history');

-- Rooms an earlier build of live editing left behind: no seed_version, and the
-- text beside the document only where that build had prepared it.
create function pg_temp.earlier(note text, sequence bigint, prepared text, saved bigint) returns void language sql as $$
  insert into private.live_notes (file_id, project_id, session_id, sequence, snapshot, prepared_source, saved_version, updated_at)
  select pg_temp.file_id(note), pg_temp.project(), gen_random_uuid(), earlier.sequence, 'AA==', earlier.prepared, saved, now() - interval '1 day';
  insert into private.live_note_updates (file_id, session_id, sequence, mutation_id, request_hash, update_data, actor_id, label)
  select pg_temp.file_id(note), pg_temp.session(note), n, gen_random_uuid(), repeat('c', 64), 'AQ==', pg_temp.person('editor'), 'Editing'
  from generate_series(1, earlier.sequence) n
$$;
set local role authenticated;
select is(pg_temp.new_note(note, E'Saved\n'), 'saved', note || ' was edited in the earlier build')
from unnest(array['never.md', 'finished.md', 'waiting.md', 'unread.md', 'overtaken.md', 'started.md']) note;
select set_config('test.finished', pg_temp.version('finished.md')::text, true);
select is(pg_temp.save(format('[{"op":"put","path":"finished.md","content":"Saved later","base_version":%s}]', pg_temp.version('finished.md'))::jsonb) ->> 'status', 'saved', 'One was finished there, and saved since');
reset role;
select pg_temp.earlier('never.md', 0, null, pg_temp.version('never.md'));
select pg_temp.earlier('finished.md', 2, E'Saved\n', current_setting('test.finished')::bigint);
select pg_temp.earlier('waiting.md', 2, E'Saved, and typed\n', pg_temp.version('waiting.md'));
select pg_temp.earlier('unread.md', 2, null, pg_temp.version('unread.md'));
select pg_temp.earlier('overtaken.md', 2, null, pg_temp.version('overtaken.md'));
select pg_temp.earlier('started.md', 2, E'Saved, and typed\n', pg_temp.version('started.md'));
select set_config('test.revision', (select revision from public.projects where id = pg_temp.project())::text, true);
set local role service_role;
select is(pg_temp.start('editor', E'Saved, and typed\n', 'started.md'), true, 'A new room starts from the text of the old one');
select is(pg_temp.typed('editor', 0, E'Saved, and typed, and more\n', 'started.md') ->> 'status', 'applied', 'And goes on');
reset role;
select private.sweep_live_notes();
select set_eq($$select file_id from private.live_notes where seed_version is null$$, array[pg_temp.file_id('unread.md'), pg_temp.file_id('overtaken.md')],
  'The sweep folds every room whose text it knows, and keeps the others');
select results_eq($$select content, author_id from public.file_versions where file_id = pg_temp.file_id('waiting.md') order by version desc limit 1$$,
  format($$values (E'Saved, and typed\n', %L::uuid)$$, pg_temp.person('editor')), 'Text that was in no version is one now, of whoever typed it');
select is(pg_temp.content('finished.md'), 'Saved later', 'A finished room changes nothing');
select is((select count(*) from public.file_versions where file_id = pg_temp.file_id('finished.md')), 2::bigint, 'And adds nothing to the history');
select is(pg_temp.size_drift(), 0::bigint, 'The size counts what was added');
update private.live_notes set updated_at = now() - interval '1 year' where seed_version is null;
select private.sweep_live_notes();
select is((select count(*) from private.live_notes where seed_version is null), 2::bigint, 'However long nobody opens them');
set local role authenticated;
select pg_temp.act_as_agent('owner');
select is(pg_temp.save(format('[{"op":"delete","path":"unread.md","base_version":%s}]', pg_temp.version('unread.md'))::jsonb) ->> 'status', 'conflict',
  'A note with text nobody has read yet cannot be deleted');
select pg_temp.act('owner');
select is(pg_temp.save(format('[{"op":"asset","path":"unread.md","asset_id":"76000000-0000-4000-8000-000000000001","base_version":%s}]', pg_temp.version('unread.md'))::jsonb) ->> 'status', 'conflict',
  'Nor become an image');
select is(pg_temp.save(format('[{"op":"move","path":"unread.md","to":"kept/unread.md","base_version":%s},{"op":"put","path":"overtaken.md","content":"Saved over it","base_version":%s}]',
  pg_temp.version('unread.md'), pg_temp.version('overtaken.md'))::jsonb) ->> 'status', 'saved', 'It moves and saves like any other');
select is(public.save_live_note(pg_temp.project(), pg_temp.file_id('unread.md')) ->> 'version', pg_temp.version('unread.md')::text, 'Asking for a version is no error');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('unread.md')) -> 'room', 'null'::jsonb, 'The app sees no room');
select is((public.read_live_note(pg_temp.project(), pg_temp.file_id('unread.md')) -> 'earlier') - 'session_id', '{"snapshot": "AA==", "updates": ["AQ==", "AQ=="]}'::jsonb,
  'The function gets the document to read');
select is(public.read_live_note(pg_temp.project(), pg_temp.file_id('started.md')) ? 'earlier', false, 'Other notes have no such thing');
create function pg_temp.earlier_text(who text, note text, source text, session uuid default null) returns boolean language sql as $$
  select public.save_earlier_live_note(pg_temp.project(), pg_temp.file_id(note), pg_temp.person(who), coalesce(session, pg_temp.session(note)), source)
$$;
set local role service_role;
select is(pg_temp.start('editor', E'Saved\n', 'unread.md'), false, 'No new room starts beside it');
select throws_ok($$select pg_temp.typed('editor', 2, 'More', 'unread.md')$$, 'PT409', null, 'And nobody types in it');
select throws_ok(format('select pg_temp.earlier_text(%L, %L, %L)', who, 'unread.md', 'No'), '42501', null, who || ' cannot pass its text')
from unnest(array['viewer', 'commenter', 'invited', 'other']) who;
select is(pg_temp.earlier_text('editor', 'unread.md', 'Wrong', gen_random_uuid()), false, 'Nor anyone the text of another room');
select is(pg_temp.earlier_text('editor', 'started.md', 'Wrong'), false, 'Nor of a room of today');
select is(pg_temp.earlier_text('editor', 'unread.md', E'Saved, and only in the document\n'), true, 'Its text is read');
select is(pg_temp.earlier_text('editor', 'overtaken.md', E'Typed before the save\n'), true, 'And that of the note saved since');
select is(pg_temp.earlier_text('editor', 'unread.md', 'Again', gen_random_uuid()), false, 'Once');
reset role;
select is(pg_temp.content('unread.md'), E'Saved, and only in the document\n', 'It is the note''s text now');
select is(pg_temp.content('overtaken.md'), 'Saved over it', 'A text the file moved on from does not replace it');
select results_eq($$select content from public.file_versions where file_id = pg_temp.file_id('overtaken.md') order by version desc limit 3$$,
  $$values ('Saved over it'), (E'Typed before the save\n'), ('Saved over it')$$, 'But is in the history');
select is((select f.version from public.project_files f where f.id = pg_temp.file_id('overtaken.md')), (select p.revision from public.projects p where p.id = pg_temp.project()),
  'So every device takes the newest version');
select is_empty($$select 1 from private.live_notes where seed_version is null$$, 'And nothing is left of the earlier build');
select is(pg_temp.size_drift(), 0::bigint, 'The size is right');
delete from private.live_notes;
delete from private.live_note_presence;

-- Several people in one version. The one who typed last is its author, and the others are named beside them.
set local role authenticated;
select is(pg_temp.new_note('together.md', E'Start\n'), 'saved', 'A note for several people');
set local role service_role;
select is(pg_temp.start('editor', E'Start\n', 'together.md'), true, 'With a room');
select is(pg_temp.typed('editor', 0, E'Start, editor\n', 'together.md') ->> 'status', 'applied', 'One types');
select is(pg_temp.typed('owner', 1, E'Start, editor, owner\n', 'together.md') ->> 'status', 'applied', 'Then another');
select is(pg_temp.typed('editor', 2, E'Start, editor, owner, editor\n', 'together.md') ->> 'status', 'applied', 'Then the first again');
set local role authenticated;
select set_config('test.together', public.save_live_note(pg_temp.project(), pg_temp.file_id('together.md')) ->> 'version', true);
create function pg_temp.writers(who text, version bigint) returns uuid[] language plpgsql as $$
begin
  perform pg_temp.act(who);
  return (select array_agg(c.user_id order by c.place) from public.file_version_coauthors c where c.file_id = pg_temp.file_id('together.md') and c.version = writers.version);
end;
$$;
select is((select v.author_id from public.file_versions v where v.file_id = pg_temp.file_id('together.md') and v.version = current_setting('test.together')::bigint),
  pg_temp.person('editor'), 'The version is by whoever typed last');
select is(pg_temp.writers('viewer', current_setting('test.together')::bigint), array[pg_temp.person('owner')], 'And names the other one');
select is(pg_temp.writers(who, current_setting('test.together')::bigint), null, who || ' does not learn who wrote it') from unnest(array['invited', 'other']) who;
select table_privs_are('public', 'file_version_coauthors', 'authenticated', array['SELECT'], 'Members can only read who wrote a version');
select table_privs_are('public', 'file_version_coauthors', 'anon', array[]::text[], 'Anonymous callers cannot');
select ok((select relrowsecurity from pg_class where oid = 'public.file_version_coauthors'::regclass), 'Row-level security is enabled on coauthors');
set local role service_role;
select is(pg_temp.typed('owner', 3, E'Alone\n', 'together.md') ->> 'status', 'applied', 'One person types alone');
select is(pg_temp.typed('editor', 4, E'Agent\nAlone\n', 'together.md', agent => 'agent-1') ->> 'status', 'applied', 'Then an agent edits');
set local role authenticated;
select is(pg_temp.writers('viewer', v.version), null, 'A version by one, person or agent, names nobody else')
from public.file_versions v where v.file_id = pg_temp.file_id('together.md') and v.version > current_setting('test.together')::bigint;

-- Accepting a suggestion over typed text. The refusal takes the version of that
-- text back with it, so the app saves the text before anyone looks again.
select pg_temp.act('owner');
select is(pg_temp.new_note('review.md', E'Start\n'), 'saved', 'A note with a suggestion');
select lives_ok($$select public.save_note_review(pg_temp.project(), pg_temp.file_id('review.md'), '77000000-0000-4000-8000-000000000001', null, pg_temp.version('review.md'), gen_random_uuid(),
  '{"base":"Start\n","suggestions":[{"id":"s","from":0,"to":0,"expected":"","insert":"x"}]}')$$, 'Someone suggests a change');
set local role service_role;
select is(pg_temp.start('editor', E'Start\n', 'review.md'), true, 'It has a room');
select is(pg_temp.typed('editor', 0, E'Start, typed\n', 'review.md') ->> 'status', 'applied', 'Someone types');
set local role authenticated;
create function pg_temp.accept() returns jsonb language sql as $$
  select public.decide_note_review(pg_temp.project(), '77000000-0000-4000-8000-000000000001', 1, gen_random_uuid(), 'accept')
$$;
select throws_ok('select pg_temp.accept()', '40001', 'The saved note changed before acceptance', 'Accepting is refused');
select is(pg_temp.content('review.md'), E'Start\n', 'And the file still looks unchanged');
select lives_ok($$select public.save_live_note(pg_temp.project(), pg_temp.file_id('review.md'))$$, 'The app saves the text');
select is(pg_temp.content('review.md'), E'Start, typed\n', 'Now everyone sees why');

-- Limits.
set local role service_role;
select is(pg_temp.start('owner', E'A typed again\n', 'second.md'), true, 'It starts again');
reset role;
update public.projects set content_bytes = 67108864 - 3 where id = pg_temp.project();
set local role service_role;
select throws_ok($$select pg_temp.typed('owner', 0, E'A typed again, and longer\n', 'second.md')$$, '54000', null, 'Typing cannot take a project past its size limit');
select is(pg_temp.typed('owner', 0, 'A', 'second.md') ->> 'status', 'applied', 'Making it shorter is always possible');
set local role authenticated;
select lives_ok('select public.count_live_request(900)', 'Requests are counted by their weight');
select throws_ok('select public.count_live_request(1)', 'PT429', null, 'And refused past the limit');
select throws_ok('select public.count_live_request(-5)', 'PT429', null, 'No weight makes room');

-- Signals.
select set_config('realtime.topic', 'live:' || pg_temp.file_id('second.md')::text, true);
select is(pg_temp.hears('viewer'), true, 'Readers of the project hear its live signals');
select throws_ok($$insert into realtime.messages (topic, extension, event, payload, private) values (realtime.topic(), 'broadcast', 'changed', '{}', true)$$,
  '42501', null, 'Nobody can send one');
select is(pg_temp.hears(who), false, who || ' hears nothing')
from unnest(array['invited', 'other']) who;
select pg_temp.act('owner');
select set_config('realtime.topic', 'live:not-a-file', true);
select lives_ok($$select 1 from realtime.messages$$, 'A malformed topic is no error');
select is(private.can_hear_live_note('live:not-a-file'), false, 'And nobody hears it');

reset role;
select * from finish();
rollback;
