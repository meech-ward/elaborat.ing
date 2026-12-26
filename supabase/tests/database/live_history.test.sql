-- How text typed live becomes file history: which saves share one version, who
-- each version names, what makes it stay as it is, and that an earlier number
-- of a version still finds it. Everything here happens in one transaction, so
-- now() stands still and the tests move stored times back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.person(who text) returns uuid language sql immutable as $$
  select (case who when 'owner' then '76000000-0000-4000-8000-000000000001' when 'editor' then '76000000-0000-4000-8000-000000000002'
    when 'commenter' then '76000000-0000-4000-8000-000000000003' when 'viewer' then '76000000-0000-4000-8000-000000000004'
    when 'third' then '76000000-0000-4000-8000-000000000006' else '76000000-0000-4000-8000-000000000005' end)::uuid
$$;
create function pg_temp.agent() returns text language sql immutable as $$ select '76000000-0000-4000-8000-000000000009' $$;
create function pg_temp.act(who text, agent boolean default false) returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', pg_temp.person(who), 'role', 'authenticated')
    || case when agent then jsonb_build_object('client_id', pg_temp.agent()) else '{}'::jsonb end)::text, true)
$$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '77000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.file_id() returns uuid language sql security definer as $$
  select id from public.project_files where project_id = pg_temp.project() and path = 'note.md'
$$;
-- What the live-notes function passes on for one checked change.
create function pg_temp.edit(who text, source text, removed integer default 0, agent text default null, origin text default null, origin_version bigint default null)
returns jsonb language sql security definer as $$
  select private.append_live_note(pg_temp.project(), n.file_id, n.session_id, pg_temp.person(edit.who), edit.agent, n.sequence, gen_random_uuid(),
    repeat('a', 64), 'Edit', 'AAA=', edit.source, '{}'::bigint[], removed => edit.removed, origin => edit.origin, origin_version => edit.origin_version)
  from private.live_notes n where n.file_id = pg_temp.file_id()
$$;
-- The save the app asks for when typing pauses.
create function pg_temp.pause() returns bigint language sql security definer as $$ select private.save_live_text(pg_temp.project()) $$;
create function pg_temp.newest() returns public.file_versions language sql security definer as $$
  select v from public.file_versions v where v.file_id = pg_temp.file_id() order by v.version desc limit 1
$$;
create function pg_temp.texts(most integer) returns text[] language sql security definer as $$
  select array_agg(t.content order by t.version desc) from (
    select v.content, v.version from public.file_versions v where v.file_id = pg_temp.file_id() order by v.version desc limit most) t
$$;
-- Everyone the newest version names, whoever typed last first.
create function pg_temp.named() returns uuid[] language sql security definer as $$
  select (pg_temp.newest()).author_id || array(select c.user_id from public.file_version_coauthors c
    where c.file_id = pg_temp.file_id() and c.version = (pg_temp.newest()).version order by c.place)
$$;
create function pg_temp.people(variadic who text[]) returns uuid[] language sql immutable as $$ select array_agg(pg_temp.person(w) order by n) from unnest(who) with ordinality t(w, n) $$;
-- Everything about the newest version happened this much longer ago.
create function pg_temp.age(back interval) returns void language sql security definer as $$
  update public.file_versions v set created_at = v.created_at - back, started_at = v.started_at - back
  where v.file_id = pg_temp.file_id() and v.version = (pg_temp.newest()).version
$$;
create function pg_temp.file_version() returns bigint language sql security definer as $$ select f.version from public.project_files f where f.id = pg_temp.file_id() $$;

select function_privs_are('private', 'save_live_text', array['uuid', 'uuid[]', 'text', 'bigint'], r, array[]::text[], r || ' cannot reach the history writer') from unnest(array['anon', 'authenticated', 'service_role']) r;
select function_privs_are('private', 'link_version', array['uuid', 'uuid', 'bigint'], r, array[]::text[], r || ' cannot end a stretch') from unnest(array['anon', 'authenticated', 'service_role']) r;
select function_privs_are('private', 'is_live', array['uuid', 'uuid'], r, array[]::text[], r || ' cannot ask whether a note is live') from unnest(array['anon', 'authenticated', 'service_role']) r;
select function_privs_are(s, 'save_live_note', array['uuid', 'uuid', 'boolean'], 'authenticated', array['EXECUTE'], s || '.save_live_note is for signed-in people') from unnest(array['public', 'private']) s;
select function_privs_are(s, 'save_live_note', array['uuid', 'uuid', 'boolean'], 'anon', array[]::text[], 'Anonymous callers cannot use ' || s || '.save_live_note') from unnest(array['public', 'private']) s;

insert into auth.users (id, email) select pg_temp.person(who), who || '@history.example.test' from unnest(array['owner', 'editor', 'commenter', 'viewer', 'other', 'third']) who;
insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, token_endpoint_auth_method, client_type)
  values (pg_temp.agent()::uuid, 'dynamic', 'https://agent.example/callback', 'authorization_code', 'History agent', 'none', 'public');
insert into private.live_settings (enabled) values (true) on conflict (id) do update set enabled = true, owners = null;
insert into public.projects (id, owner_id, title) values (pg_temp.project(), pg_temp.person('owner'), 'Live history');
insert into public.project_members (project_id, user_id, role, accepted_at) values
  (pg_temp.project(), pg_temp.person('editor'), 'editor', now()), (pg_temp.project(), pg_temp.person('third'), 'editor', now()),
  (pg_temp.project(), pg_temp.person('commenter'), 'commenter', now()), (pg_temp.project(), pg_temp.person('viewer'), 'viewer', now());
set local role authenticated;
select pg_temp.act('owner');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"note.md","content":"Start"}]') ->> 'status', 'saved', 'A note');
reset role;
select results_eq($$select (pg_temp.newest()).origin, (pg_temp.newest()).origin_version, (pg_temp.newest()).started_at, (pg_temp.newest()).first_version$$,
  $$values ('save', null::bigint, null::timestamptz, null::bigint)$$, 'An ordinary save says nothing about typing');
select is(public.start_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.person('owner'), gen_random_uuid(), 'Start', 'AAA='), true, 'The room starts');

-- One stretch of typing by several people.
select pg_temp.edit('owner', 'Start one'); select pg_temp.pause();
select is(pg_temp.texts(5), array['Start one', 'Start'], 'The first pause makes a version');
select results_eq($$select (pg_temp.newest()).origin, (pg_temp.newest()).started_at is not null, (pg_temp.newest()).first_version$$, $$values ('automatic', true, null::bigint)$$, 'It is a version nobody asked for');
select pg_temp.edit('editor', 'Start one two'); select pg_temp.pause();
select pg_temp.edit('third', 'Start one two three'); select pg_temp.pause();
select is(pg_temp.texts(5), array['Start one two three', 'Start'], 'Three saves in one stretch are one version, and the text before it stays');
select is((pg_temp.newest()).version, pg_temp.file_version(), 'Its number is the file''s version');
select is((pg_temp.newest()).version, 4::bigint, 'And moves on with every save');
select is((pg_temp.newest()).first_version, 2::bigint, 'It remembers its first number');
select is(pg_temp.named(), pg_temp.people('third', 'editor', 'owner'), 'It names everyone who typed in the whole stretch, the last one first');
select pg_temp.edit('owner', 'Start one two three four'); select pg_temp.edit('editor', 'Start one two three four five'); select pg_temp.pause();
select is(pg_temp.named(), pg_temp.people('editor', 'owner', 'third'), 'Each of them once');
select is((select count(*)::int from public.file_version_coauthors c where c.file_id = pg_temp.file_id()), 2, 'And nobody is left behind under an earlier number');
select is(array(select m.payload ->> 'quiet' from realtime.messages m where m.topic = 'project:' || pg_temp.project() order by (m.payload ->> 'revision')::bigint),
  array[null, 'true', 'true', 'true', 'true'], 'Saves of typing send quiet signals, and an ordinary save does not');
select is(array(select jsonb_object_keys(m.payload - 'id') from realtime.messages m where m.topic = 'project:' || pg_temp.project() and m.payload ? 'quiet' group by 1 order by 1),
  array['quiet', 'revision'], 'A signal never says which file changed');
set local role authenticated;
select pg_temp.act('viewer');
select is((select count(*)::int from public.file_versions v where v.origin = 'automatic' and v.first_version = 2 and v.started_at is not null), 1, 'Anyone who can read the project sees how a version came about');
select pg_temp.act('other');
select is((select count(*)::int from public.file_versions), 0, 'Another account sees nothing of it');
select is((select count(*)::int from public.file_version_coauthors), 0, 'Nor who wrote it');
reset role;

-- What ends a stretch.
select pg_temp.age(interval '6 minutes'); select pg_temp.edit('owner', 'After a pause'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After a pause', 'Start one two three four five'], 'A pause of five minutes starts a new version');
select is(pg_temp.named(), pg_temp.people('owner'), 'Which names only who typed in it');
update public.file_versions v set started_at = now() - interval '11 minutes' where v.file_id = pg_temp.file_id() and v.version = pg_temp.file_version();
select pg_temp.edit('owner', 'After ten minutes'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After ten minutes', 'After a pause'], 'So do ten minutes of typing');
select is(private.continues_stretch('2026-01-01 23:55+00', '2026-01-01 23:58+00', '2026-01-01 23:59:59+00'), true, 'A stretch lasts until midnight UTC');
select is(private.continues_stretch('2026-01-01 23:55+00', '2026-01-01 23:58+00', '2026-01-02 00:00+00'), false, 'And never crosses it');
set local timezone = 'America/Vancouver';
select is(private.continues_stretch('2026-01-01 23:55+00', '2026-01-01 23:58+00', '2026-01-02 00:00+00'), false, 'Also for a session in another time zone');
reset timezone;
select is(private.continues_stretch('2026-01-01 12:00+00', '2026-01-01 12:09:30+00', '2026-01-01 12:10+00'), false, 'Ten minutes are the most');

-- Text taken out stays in history: what was there just before one large deletion, and before many small ones.
select pg_temp.edit('owner', 'After ten minutes, and typed just now'); select pg_temp.age(interval '3 seconds');
select pg_temp.edit('editor', 'Short', 100); select pg_temp.pause();
select is(pg_temp.texts(2), array['Short', 'After ten minutes, and typed just now'], 'A large deletion starts a new version, and what was there just before it stays');
select pg_temp.edit('editor', 'Shorter', 400); select pg_temp.edit('editor', 'Shortest', 400);
select is(pg_temp.texts(1), array['Short'], 'Many large deletions at once do not each make a version');
select pg_temp.pause();
select is(pg_temp.texts(2), array['Shortest', 'Short'], 'But the next pause does');
select pg_temp.edit('owner', 'With a paragraph'); select pg_temp.pause();
select pg_temp.edit('owner', 'With a para', 60); select pg_temp.pause();
select is(pg_temp.texts(2), array['With a para', 'Short'], 'Small deletions stay in the stretch');
select pg_temp.edit('owner', 'With', 60); select pg_temp.pause();
select is(pg_temp.texts(3), array['With', 'With a para', 'Short'], 'Until together they took out 100 characters');
select pg_temp.edit('owner', 'With more'); select pg_temp.pause();
select is(pg_temp.texts(2), array['With more', 'With a para'], 'Then the count starts again');

-- An agent's edit is a version with only that edit in it.
select pg_temp.edit('editor', 'With more, typed'); select pg_temp.edit('owner', 'With more, typed, agent', 0, pg_temp.agent());
select pg_temp.edit('editor', 'With more, typed, agent, after'); select pg_temp.pause();
select results_eq($$select v.content, v.agent_client_id is not null, v.origin from public.file_versions v where v.file_id = pg_temp.file_id() order by v.version desc limit 3$$,
  $$values ('With more, typed, agent, after', false, 'automatic'), ('With more, typed, agent', true, 'save'), ('With more, typed', false, 'automatic')$$,
  'What people type is never in an agent''s version, nor the agent''s text in theirs');
select is((select m.payload ->> 'quiet' from realtime.messages m where m.topic = 'project:' || pg_temp.project() order by (m.payload ->> 'revision')::bigint desc offset 1 limit 1), null, 'An agent''s edit is no quiet news');
set local role authenticated;
select pg_temp.act('viewer');
select is(jsonb_array_length(public.list_agent_changes(pg_temp.project()) -> 'changes'), 1, 'Agent changes lists the agent''s edit and nothing people typed');
select is(public.get_agent_change(pg_temp.project(), pg_temp.file_id(), (public.list_agent_changes(pg_temp.project()) #>> '{changes,0,version}')::bigint) #>> '{previous,content}',
  'With more, typed', 'And compares it with what people had typed until then');

-- Save keeps the version as it is, with or without new text.
select pg_temp.act('editor');
select is((public.save_live_note(pg_temp.project(), pg_temp.file_id(), true) ->> 'version')::bigint, pg_temp.file_version(), 'Save works on text that has already saved itself');
select is((pg_temp.newest()).origin, 'save', 'It marks the version as one somebody chose');
select pg_temp.edit('owner', 'After Save'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After Save', 'With more, typed, agent, after'], 'Later typing starts a new version');
select pg_temp.edit('editor', 'After Save, chosen');
select public.save_live_note(pg_temp.project(), pg_temp.file_id(), true);
select is(pg_temp.texts(2), array['After Save, chosen', 'With more, typed, agent, after'], 'Save in the middle of a stretch ends it with the newest text');
select results_eq($$select (pg_temp.newest()).origin, pg_temp.named()$$, $$values ('save', pg_temp.people('editor', 'owner'))$$, 'And names everyone in it');
select pg_temp.edit('owner', 'After Save, more'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After Save, more', 'After Save, chosen'], 'Nothing goes into it any more');
select public.save_live_note(pg_temp.project(), pg_temp.file_id());
select pg_temp.edit('owner', 'After Save, more, on'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After Save, more, on', 'After Save, chosen'], 'An app from before that only asks for a version ends no stretch');

-- An agent saves before it reads, and its answer names the version. An edit made from it is compared with it.
select pg_temp.edit('owner', 'After Save, as read');
select pg_temp.act('editor', true);
select set_config('test.read', public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', true);
select is((select v.content from public.file_versions v where v.file_id = pg_temp.file_id() and v.version = current_setting('test.read')::bigint), 'After Save, as read', 'An agent gets the text as it is now, as a version');
select pg_temp.edit('owner', 'After Save, typed since'); select pg_temp.pause();
select is((select v.content from public.file_versions v where v.file_id = pg_temp.file_id() and v.version = current_setting('test.read')::bigint), 'After Save, as read', 'The version an agent read stays');
select set_config('test.read', public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', true);
select pg_temp.edit('owner', 'After Save, typed after that'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After Save, typed after that', 'After Save, typed since'], 'Also when there was nothing new to save');
-- A refused save tells an agent the text and version too.
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"note.md","content":"Mine","base_version":1}]') #>> '{conflicts,0,current,content}', 'After Save, typed after that', 'A conflict gives an agent the newest text');
select pg_temp.edit('owner', 'After the conflict'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After the conflict', 'After Save, typed after that'], 'And that version stays as well');
select pg_temp.act('editor');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"note.md","content":"Mine","base_version":1}]') ->> 'status', 'conflict', 'A person''s app keeps the text it had itself');
select pg_temp.edit('owner', 'After a person''s conflict'); select pg_temp.pause();
select is(pg_temp.texts(2), array['After a person''s conflict', 'After Save, typed after that'], 'So the stretch goes on');
select is((public.save_live_note(pg_temp.project(), pg_temp.file_id(), true) ->> 'version')::bigint, pg_temp.file_version(), 'A ' || who || '''s agent only learns the version') from unnest(array['viewer', 'commenter']) who, lateral pg_temp.act(who, true);
select is((pg_temp.newest()).origin, 'automatic', 'And changes nothing');
-- What their agent read stays all the same, so a reply that names it links that text.
reset role;
do $$ declare who text; begin
  foreach who in array array['viewer', 'commenter'] loop
    perform pg_temp.edit('owner', 'Read by the agent of a ' || who); perform pg_temp.pause();
    perform pg_temp.edit('owner', 'Read by the agent of a ' || who || ', typed on');
    perform pg_temp.act(who); perform public.save_live_note(pg_temp.project(), pg_temp.file_id(), true);
    perform set_config('test.open_' || who, coalesce((select n.stretch_version from private.live_notes n where n.file_id = pg_temp.file_id())::text, 'ended'), true);
    perform pg_temp.act(who, true);
    perform set_config('test.read_' || who, public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version', true);
    perform pg_temp.pause();
  end loop; end $$;
select isnt(current_setting('test.open_' || who), 'ended', 'A ' || who || ' who opens the note changes nothing') from unnest(array['viewer', 'commenter']) who;
select is((select v.content from public.file_versions v where v.file_id = pg_temp.file_id() and v.version = current_setting('test.read_' || who)::bigint), 'Read by the agent of a ' || who, 'What the agent of a ' || who || ' read stays, without what was typed since')
from unnest(array['viewer', 'commenter']) who;
set local role authenticated;
select pg_temp.act('other');
select throws_ok($$select public.save_live_note(pg_temp.project(), pg_temp.file_id(), true)$$, '42501', null, 'A stranger cannot save');
select pg_temp.act('other', true);
select throws_ok($$select public.save_live_note(pg_temp.project(), pg_temp.file_id(), true)$$, '42501', null, 'Nor can their agent');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$select public.save_live_note(null, null, true)$$, '42501', null, 'Nor someone who is not signed in');

-- A reply that links a number inside a stretch links the version that holds it, which then stays as it is.
reset role;
select set_config('test.linked', pg_temp.file_version()::text, true);
select pg_temp.edit('owner', 'Linked, and typed on'); select pg_temp.pause();
insert into public.comment_threads (id, project_id, file_id, anchor, created_by, file_version)
  select '78000000-0000-4000-8000-000000000001', pg_temp.project(), pg_temp.file_id(), '{"kind":"document"}', pg_temp.person('owner'), 1;
set local role authenticated;
select pg_temp.act('commenter');
create function pg_temp.reply(comment uuid, version bigint) returns bigint language sql as $$
  select (public.reply_comment('78000000-0000-4000-8000-000000000001', comment, 'Done', version) -> 'comment' ->> 'file_version')::bigint
$$;
select isnt(current_setting('test.linked')::bigint, pg_temp.file_version(), 'The number has moved on');
select is(pg_temp.reply('78000000-0000-4000-8000-000000000002', current_setting('test.linked')::bigint), pg_temp.file_version(), 'A reply links the version that grew past the number it gave');
select is(pg_temp.reply('78000000-0000-4000-8000-000000000003', 1), 1::bigint, 'And an ordinary one by its own number');
select throws_ok($$select pg_temp.reply(gen_random_uuid(), 99999)$$, '22023', 'No such version of this file', 'A number that never existed is refused');
reset role;
select set_config('test.linked', pg_temp.file_version()::text, true);
select pg_temp.edit('owner', 'Linked, and later'); select pg_temp.pause();
select is(pg_temp.texts(2), array['Linked, and later', 'Linked, and typed on'], 'A linked version never changes again');
select is((select v.content from public.file_versions v where v.file_id = pg_temp.file_id() and v.version = current_setting('test.linked')::bigint), 'Linked, and typed on', 'And keeps its number');
set local role authenticated;
select pg_temp.act('other');
select throws_ok($$select pg_temp.reply(gen_random_uuid(), 1)$$, '42501', null, 'A stranger learns nothing about versions');
reset role;

-- A visitor of a link comments on a page that is a moment old, and only on a live note.
set local role authenticated;
select pg_temp.act('owner');
select set_config('test.token', public.set_file_share(pg_temp.project(), pg_temp.file_id(), true) ->> 'token', true);
select pg_temp.act('other');
create function pg_temp.visit(version bigint) returns jsonb language sql as $$
  select public.add_file_share_comment(current_setting('test.token'), gen_random_uuid(), gen_random_uuid(), version, '{"kind":"document"}', 'Hello')
$$;
select lives_ok($$select pg_temp.visit(current_setting('test.linked')::bigint)$$, 'A visitor comments on a page people have typed in since');
select throws_ok($$select pg_temp.visit(pg_temp.file_version() + 1)$$, '40001', null, 'But on no version that is still to come');
reset role;
update private.live_settings set enabled = false;
set local role authenticated;
select throws_ok($$select pg_temp.visit(current_setting('test.linked')::bigint)$$, '40001', 'The file changed. Refresh before commenting.', 'With live editing off an older page is refused as before');
select lives_ok($$select pg_temp.visit(pg_temp.file_version())$$, 'And the newest one is not');
reset role;
update private.live_settings set enabled = true;

-- A move, a save made elsewhere and a new room end a stretch by themselves.
set local role authenticated;
select pg_temp.act('owner');
select is(public.save_files(pg_temp.project(), gen_random_uuid(), format('[{"op":"put","path":"note.md","content":"Saved elsewhere","base_version":%s}]', pg_temp.file_version())::jsonb) ->> 'status', 'saved', 'Someone saves outside the room');
reset role;
select is(private.append_live_note(pg_temp.project(), n.file_id, n.session_id, pg_temp.person('viewer'), null, n.sequence, gen_random_uuid(), repeat('a', 64), '', 'AAA=', 'Saved elsewhere', '{}', removed => 500, take_in_version => pg_temp.file_version()) ->> 'status', 'applied', 'The room takes it in')
from private.live_notes n where n.file_id = pg_temp.file_id();
select pg_temp.edit('owner', 'Saved elsewhere, typed'); select pg_temp.pause();
select is(pg_temp.texts(3), array['Saved elsewhere, typed', 'Saved elsewhere', 'Linked, and later'], 'Every version around it stays');
select pg_temp.edit('owner', 'Saved elsewhere, typed on'); select pg_temp.pause();
select is(pg_temp.texts(2), array['Saved elsewhere, typed on', 'Saved elsewhere'], 'Text a save took out counts for no stretch');

-- Restores and undone agent edits have a version of their own and say which one they were about.
select set_config('test.count', (select c.uses from private.limit_counters c where c.user_id = pg_temp.person('editor') and c.name = 'saves_per_minute')::text, true);
select pg_temp.edit('editor', 'Saved elsewhere, typed on, just now');
select is((pg_temp.edit('editor', 'Start', 30, null, 'restore', 1) ->> 'version')::bigint, pg_temp.file_version(), 'A restore is a version at once');
select is(pg_temp.texts(2), array['Start', 'Saved elsewhere, typed on, just now'], 'And what was typed before it stays');
select results_eq($$select (pg_temp.newest()).origin, (pg_temp.newest()).origin_version, (pg_temp.newest()).author_id, (pg_temp.newest()).started_at$$, $$values ('restore', 1::bigint, pg_temp.person('editor'), null::timestamptz)$$, 'It records which version it brought back');
select is((select c.uses from private.limit_counters c where c.user_id = pg_temp.person('editor') and c.name = 'saves_per_minute'), current_setting('test.count')::integer + 1, 'It counts as one save');
select pg_temp.edit('owner', 'Start again'); select pg_temp.pause();
select is(pg_temp.texts(2), array['Start again', 'Start'], 'Typing after it starts a new version');
select throws_ok($$select pg_temp.edit('editor', 'x', 0, null, 'restore')$$, '23514', null, 'A restore must say of what');
-- The version that someone brings back can take newer text just before. Then it is looked at again.
select set_config('test.growing', pg_temp.file_version()::text, true);
select pg_temp.edit('editor', 'Start again, and more');
select set_config('test.sequence', (select n.sequence from private.live_notes n where n.file_id = pg_temp.file_id())::text, true);
select is(pg_temp.edit('editor', 'Start again', 9, null, 'restore', current_setting('test.growing')::bigint), '{"status": "retry"}'::jsonb, 'A version that grew meanwhile is not brought back under its earlier number');
select is(pg_temp.texts(2), array['Start again, and more', 'Start'], 'What was typed is saved');
select is((select n.sequence::text from private.live_notes n where n.file_id = pg_temp.file_id()), current_setting('test.sequence'), 'And the text is not changed');

-- Nobody can change or remove history.
set local role authenticated;
select pg_temp.act('owner', true);
select throws_ok($$delete from public.file_versions$$, '42501', null, 'Agents cannot delete versions');
select throws_ok($$update public.file_versions set content = 'x'$$, '42501', null, 'Or change them');
select throws_ok($$select private.save_live_text(pg_temp.project())$$, '42501', null, 'Or reach the history writer');
select throws_ok($$select private.link_version(pg_temp.project(), pg_temp.file_id(), 1)$$, '42501', null, 'Or end a stretch');
select pg_temp.act('owner');
select throws_ok($$delete from public.file_versions$$, '42501', null, 'Nor can people delete versions');
reset role;
select is_empty($$select 1 from public.file_versions v where v.file_id = pg_temp.file_id() and v.first_version is not null and v.origin not in ('automatic', 'save')$$, 'Only typing ever took newer text');

-- An account that is deleted in the middle of a stretch leaves its place empty.
select pg_temp.edit('third', 'Start again, third'); select pg_temp.pause();
select pg_temp.edit('editor', 'Start again, third, editor'); select pg_temp.pause();
delete from auth.users where id = pg_temp.person('third');
select pg_temp.edit('owner', 'Start again, third, editor, owner'); select pg_temp.pause();
select is(pg_temp.named(), array[pg_temp.person('owner'), pg_temp.person('editor'), null], 'Whoever is left is named, and someone who is gone still counts');
delete from auth.users where id = pg_temp.person('editor');
select pg_temp.edit('owner', 'Start again, and on'); select pg_temp.pause();
select is(pg_temp.texts(2), array['Start again, and on', 'Start'], 'The stretch goes on without them');

-- An archived note can still be read, and typing after unarchiving goes on.
set local role authenticated;
select pg_temp.act('owner');
select lives_ok($$select public.archive_project(pg_temp.project())$$, 'The project is archived');
select pg_temp.act('owner', true);
select is((public.save_live_note(pg_temp.project(), pg_temp.file_id()) ->> 'version')::bigint, pg_temp.file_version(), 'An agent still reads its notes');
reset role;
select is(pg_temp.texts(1), array['Start again, and on'], 'Nothing changed');
select is((select n.stretch_version from private.live_notes n where n.file_id = pg_temp.file_id()), null, 'And the version it read stays as it is');

select * from finish();
rollback;
