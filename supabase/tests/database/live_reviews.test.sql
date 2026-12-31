-- Suggestions on a note people are editing live: the review follows the note,
-- accepting is one live edit, and a decision is final. What the live-notes
-- function works out (where a suggestion is now) is passed in directly here.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
create function pg_temp.person(who text) returns uuid language sql immutable as $$
  select (case who when 'owner' then '7a000000-0000-4000-8000-000000000001' when 'editor' then '7a000000-0000-4000-8000-000000000002'
    when 'commenter' then '7a000000-0000-4000-8000-000000000003' when 'viewer' then '7a000000-0000-4000-8000-000000000004'
    when 'invited' then '7a000000-0000-4000-8000-000000000006' else '7a000000-0000-4000-8000-000000000005' end)::uuid
$$;
create function pg_temp.act(who text, agent boolean default false) returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', pg_temp.person(who), 'role', 'authenticated')
    || case when agent then '{"client_id":"7a000000-0000-4000-8000-000000000009"}'::jsonb else '{}'::jsonb end)::text, true) $$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '7b000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.review() returns uuid language sql immutable as $$ select '7b000000-0000-4000-8000-000000000002'::uuid $$;
create function pg_temp.file_id() returns uuid language sql security definer as $$ select id from public.project_files where project_id = pg_temp.project() and path like '%note.md' $$;
create function pg_temp.file() returns public.project_files language sql security definer as $$ select f from public.project_files f where f.id = pg_temp.file_id() $$;
create function pg_temp.stored() returns public.note_reviews language sql security definer as $$ select r from public.note_reviews r where r.id = pg_temp.review() $$;
create function pg_temp.item(id text, at integer, expected text, insert text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'from', at, 'to', at + length(expected), 'expected', expected, 'insert', insert) $$;
create function pg_temp.lost(id text, expected text, insert text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'expected', expected, 'insert', insert, 'before', 'x ', 'after', ' y') $$;
create function pg_temp.save_review(suggestions jsonb, base text default null, expected bigint default null, base_version bigint default null) returns jsonb language sql as $$
  select public.save_note_review(pg_temp.project(), pg_temp.file_id(), pg_temp.review(), coalesce(expected, (pg_temp.stored()).version), coalesce(base_version, (pg_temp.stored()).base_version),
    gen_random_uuid(), jsonb_build_object('base', coalesce(base, (pg_temp.stored()).payload ->> 'base'), 'suggestions', suggestions)) $$;
create function pg_temp.typed(who text, source text) returns jsonb language sql security definer as $$
  select private.append_live_note(pg_temp.project(), n.file_id, n.session_id, pg_temp.person(who), null, n.sequence, gen_random_uuid(), repeat('a', 64), '', 'AAA=', typed.source, '{}'::bigint[])
  from private.live_notes n where n.file_id = pg_temp.file_id() $$;
create function pg_temp.pause() returns bigint language sql security definer as $$ select private.save_live_text(pg_temp.project()) $$;
create function pg_temp.sequence() returns bigint language sql security definer as $$ select n.sequence from private.live_notes n where n.file_id = pg_temp.file_id() $$;
create function pg_temp.session() returns uuid language sql security definer as $$ select n.session_id from private.live_notes n where n.file_id = pg_temp.file_id() $$;
create function pg_temp.accept(who text, mutation uuid, ids text[], next_source text, suggestions jsonb, displaced jsonb default '[]', expected bigint default null, agent text default null,
  hash text default repeat('b', 64), sequence bigint default null)
returns jsonb language sql as $$
  select public.accept_live_suggestions(pg_temp.project(), pg_temp.file_id(), pg_temp.session(), pg_temp.person(accept.who), accept.agent, coalesce(accept.sequence, pg_temp.sequence()), accept.mutation,
    accept.hash, 'Accepted a suggestion', 'AAA=', accept.next_source, '{}'::bigint[], pg_temp.review(), coalesce(accept.expected, (pg_temp.stored()).version), accept.ids, accept.suggestions, accept.displaced) $$;
create function pg_temp.rebase(who text, suggestions jsonb, displaced jsonb default '[]', base_version bigint default null, expected bigint default null) returns jsonb language sql as $$
  select public.rebase_note_review(pg_temp.project(), pg_temp.review(), pg_temp.person(who), coalesce(expected, (pg_temp.stored()).version), coalesce(base_version, (pg_temp.file()).version), suggestions, displaced) $$;
create function pg_temp.reject(id text, expected bigint default null) returns jsonb language sql as $$
  select public.decide_note_review(pg_temp.project(), pg_temp.review(), coalesce(expected, (pg_temp.stored()).version), gen_random_uuid(), 'reject', id) $$;
-- Everything a refused or repeated request must leave alone.
create function pg_temp.state() returns text language sql security definer as $$
  select jsonb_build_array(pg_temp.file(), pg_temp.stored(), pg_temp.sequence(), (select count(*) from public.file_versions where project_id = pg_temp.project()),
    (select count(*) from public.note_review_decisions where project_id = pg_temp.project()), (select p.revision from public.projects p where p.id = pg_temp.project()))::text $$;
create function pg_temp.callable_by(who text) returns text[] language sql as $$
  select coalesce(array_agg((n.nspname || '.' || p.proname) collate "C" order by (n.nspname || '.' || p.proname) collate "C"), '{}')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and (p.proname ~ 'note_review|suggestion') and has_function_privilege(who, p.oid, 'execute') $$;

select is(pg_temp.callable_by('anon'), array[]::text[], 'Anonymous callers can run nothing');
select is(pg_temp.callable_by('authenticated'), array['private.decide_note_review', 'private.finish_note_review', 'private.get_note_review', 'private.save_note_review',
  'public.decide_note_review', 'public.finish_note_review', 'public.get_note_review', 'public.save_note_review'], 'People and their agents cannot move or accept with text of their own');
select is(pg_temp.callable_by('service_role'), array['private.accept_live_suggestions', 'private.rebase_note_review', 'public.accept_live_suggestions', 'public.rebase_note_review'],
  'The service moves and accepts, and nothing else');

insert into auth.users (id, email) select pg_temp.person(who), who || '@review.example.test' from unnest(array['owner', 'editor', 'commenter', 'viewer', 'invited', 'other']) who;
insert into private.live_settings (enabled) values (true) on conflict (id) do update set enabled = true, owners = null;
insert into public.projects (id, owner_id, title) values (pg_temp.project(), pg_temp.person('owner'), 'Live reviews');
insert into public.project_members (project_id, user_id, role, accepted_at) values (pg_temp.project(), pg_temp.person('editor'), 'editor', now()),
  (pg_temp.project(), pg_temp.person('commenter'), 'commenter', now()), (pg_temp.project(), pg_temp.person('viewer'), 'viewer', now()), (pg_temp.project(), pg_temp.person('invited'), 'editor', null);
set local role authenticated;
select pg_temp.act('owner');
select public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"note.md","content":"alpha middle omega"}]');
select pg_temp.act('commenter');
select lives_ok($$select public.save_note_review(pg_temp.project(), pg_temp.file_id(), pg_temp.review(), null, 1, gen_random_uuid(),
  jsonb_build_object('base', 'alpha middle omega', 'suggestions', jsonb_build_array(pg_temp.item('a', 0, 'alpha', 'ALPHA'), pg_temp.item('o', 13, 'omega', 'OMEGA'))))$$, 'A commenter suggests on the saved text');

-- Without a room everything is as it always was.
select throws_ok($$select pg_temp.reject('a')$$, '42501', 'Changing this project needs editor access', 'In a note without a room a commenter declines nothing');
select pg_temp.act('owner');
savepoint without_a_room;
select lives_ok($$select public.save_files(pg_temp.project(), gen_random_uuid(), '[{"op":"put","path":"note.md","content":"Hello alpha middle omega","base_version":1}]')$$, 'The note is saved again');
select throws_ok($$select pg_temp.save_review((pg_temp.stored()).payload -> 'suggestions')$$, '40001', 'The saved note changed or disappeared. Keep the review for recovery.', 'And the review stays with the text it was written for');
rollback to without_a_room;

reset role;
select is(public.start_live_note(pg_temp.project(), pg_temp.file_id(), pg_temp.person('owner'), gen_random_uuid(), 'alpha middle omega', 'AAA='), true, 'The note gets a room');
select pg_temp.typed('owner', 'Hello alpha middle omega'); select pg_temp.pause();
select is((pg_temp.file()).version, 3::bigint, 'Someone types');

-- A contributor goes on working against the text the review was written for.
set local role authenticated;
select pg_temp.act('commenter');
select is(pg_temp.save_review(jsonb_build_array(pg_temp.item('a', 0, 'alpha', 'ALPHA'), pg_temp.item('m', 6, 'middle', 'MIDDLE'), pg_temp.item('o', 13, 'omega', 'OMEGA'))) #>> '{review,version}', '2', 'Suggesting goes on after the note was saved again');
select throws_ok($$select pg_temp.save_review('[]', 'Hello alpha middle omega', base_version => 3)$$, '40001', null, 'Only the service moves a review to newer text');
select throws_ok($$select pg_temp.save_review((pg_temp.stored()).payload -> 'suggestions', expected => 1)$$, '40001', null, 'An older look at the review is refused as before');
select pg_temp.act('viewer');
select throws_ok($$select pg_temp.save_review(jsonb_build_array(pg_temp.item('a', 0, 'alpha', 'Changed'), pg_temp.item('m', 6, 'middle', 'MIDDLE')))$$, '42501', null, 'A viewer cannot suggest');
select pg_temp.act('commenter');

-- The service moves the review, and can change nothing else.
create function pg_temp.moved() returns jsonb language sql immutable as $$ select jsonb_build_array(pg_temp.item('a', 6, 'alpha', 'ALPHA'), pg_temp.item('m', 12, 'middle', 'MIDDLE'), pg_temp.item('o', 19, 'omega', 'OMEGA')) $$;
reset role;
select set_config('test.state', pg_temp.state(), true);
set local role service_role;
select throws_ok(format('select pg_temp.rebase(%L, pg_temp.moved())', who), '42501', null, who || ' cannot have suggestions moved') from unnest(array['viewer', 'invited', 'other']) who;
select throws_ok($$select pg_temp.rebase('commenter', jsonb_set(pg_temp.moved(), '{0,insert}', '"other words"'))$$, '22023', 'Moving suggestions cannot change them', 'Moving cannot reword a suggestion');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved() - 0)$$, '22023', 'Moving suggestions cannot change them', 'Or drop one');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved(), jsonb_build_array(pg_temp.lost('new', 'x', 'y')))$$, '22023', 'Moving suggestions cannot change them', 'Or add one');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved(), jsonb_build_array(pg_temp.lost('m', 'middle', 'MIDDLE')))$$, '22023', 'Moving suggestions cannot change them', 'Or have one twice');
select throws_ok($$select pg_temp.rebase('commenter', jsonb_set(pg_temp.moved(), '{0,from}', '5'))$$, '22023', null, 'Or place one on other text');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved() - 1, jsonb_build_array(pg_temp.lost('m', 'middle', 'MIDDLE') || jsonb_build_object('before', repeat('x', 33))))$$, '22023', null, 'Only 32 characters around a displaced one are kept');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved() - 1, jsonb_build_array(pg_temp.lost('m', 'middle', 'MIDDLE') || '{"note":"x"}'))$$, '22023', null, 'And nothing else');
select throws_ok($$select pg_temp.rebase('commenter', null)$$, '22023', null, 'Suggestions are required');
select throws_ok($$select pg_temp.rebase('commenter', pg_temp.moved(), expected => 1)$$, 'PT409', null, 'An older look at the review moves nothing');
select throws_ok($$select public.rebase_note_review(pg_temp.project(), gen_random_uuid(), pg_temp.person('owner'), 1, 3, '[]', '[]')$$, '42501', null, 'Nor a review that is not there');
select is(pg_temp.rebase('commenter', pg_temp.moved(), base_version => 1) ->> 'status', 'retry', 'A note saved again in between is read again');
reset role;
select is(pg_temp.state(), current_setting('test.state'), 'None of that changed anything');
set local role service_role;
select is(pg_temp.rebase('commenter', pg_temp.moved() - 1, jsonb_build_array(pg_temp.lost('m', 'middle', 'MIDDLE'))) ->> 'status', 'applied', 'A suggestion can lose its place and keeps its words');
select is(pg_temp.rebase('commenter', '[]', expected => 1) #>> '{review,version}', '3', 'Whoever comes second is told where it is now');
reset role;
select results_eq($$select (pg_temp.stored()).base_version, (pg_temp.stored()).payload ->> 'base', (pg_temp.stored()).updated_by$$, $$values (3::bigint, 'Hello alpha middle omega', pg_temp.person('commenter'))$$, 'The review stands on the newest text');
select is((pg_temp.stored()).original_bundle ->> 'base', 'alpha middle omega', 'What it started from stays archived');
select is((select p.revision from public.projects p where p.id = pg_temp.project()), 4::bigint, 'And the project has no news');
set local role authenticated;
select pg_temp.act('viewer');
select is(public.get_note_review(pg_temp.project(), pg_temp.file_id()) #>> '{review,displaced,0,id}', 'm', 'Readers see the displaced one');
select pg_temp.act('editor');
select throws_ok($$select pg_temp.save_review(jsonb_build_array(pg_temp.item('a', 6, 'alpha', 'ALPHA'), pg_temp.item('m', 12, 'middle', 'MIDDLE')))$$, '40001', null, 'Saving cannot put a displaced suggestion in twice');
select is(pg_temp.save_review(jsonb_build_array(pg_temp.item('a', 6, 'alpha', 'ALPHA'), pg_temp.item('e', 12, 'middle', 'Editor'), pg_temp.item('o', 19, 'omega', 'OMEGA'))) #> '{review,suggestion_authors}',
  jsonb_build_object('a', pg_temp.person('commenter'), 'e', pg_temp.person('editor'), 'm', pg_temp.person('commenter'), 'o', pg_temp.person('commenter')), 'Everyone stays the author of their own, with or without a place');

-- The way ordinary notes accept is no way around that for an agent, whoever suggested: this very request is accepted from a person.
create function pg_temp.decide(id text) returns jsonb language sql as $$
  select public.decide_note_review(pg_temp.project(), pg_temp.review(), (pg_temp.stored()).version, gen_random_uuid(), 'accept', id) $$;
select pg_temp.act('editor', agent => true);
select throws_ok(format('select pg_temp.decide(%L)', id), '42501', 'Only a person can accept suggestions', 'An agent cannot accept ' || what || ' through the ordinary review')
from (values ('a', 'someone else''s suggestion'), ('e', 'one of the person it works for'), (null, 'all of them')) v(id, what);
select is((pg_temp.file()).version, 3::bigint, 'Nothing of it is in the note');
select pg_temp.act('editor');
savepoint by_a_person;
select is(pg_temp.decide('a') #>> '{file,content}', 'Hello ALPHA middle omega', 'A person can');
rollback to by_a_person;

-- Accept. Nobody's typing in between is lost, and the version holds only the suggestion.
reset role;
select pg_temp.typed('owner', 'Hello, alpha middle omega');
select set_config('test.state', pg_temp.state(), true);
create function pg_temp.rest() returns jsonb language sql immutable as $$ select jsonb_build_array(pg_temp.item('e', 13, 'middle', 'Editor'), pg_temp.item('o', 20, 'omega', 'OMEGA')) $$;
create function pg_temp.away() returns jsonb language sql immutable as $$ select jsonb_build_array(pg_temp.lost('m', 'middle', 'MIDDLE')) $$;
set local role service_role;
select throws_ok(format('select pg_temp.accept(%L, gen_random_uuid(), array[''a''], ''Hello, ALPHA middle omega'', pg_temp.rest(), pg_temp.away())', who), '42501', null, who || ' cannot accept') from unnest(array['commenter', 'viewer', 'invited', 'other']) who;
select throws_ok($$select pg_temp.accept('owner', gen_random_uuid(), array['a'], 'Hello, ALPHA middle omega', pg_temp.rest(), pg_temp.away(), agent => 'some-agent')$$, '42501', 'Only a person can accept suggestions', 'An agent cannot accept');
select throws_ok($$select pg_temp.accept('editor', gen_random_uuid(), array['a'], 'Hello, ALPHA middle omega', '[]', pg_temp.away())$$, '22023', 'Accepting suggestions cannot change the others', 'Accepting one cannot drop another');
select throws_ok($$select pg_temp.accept('editor', gen_random_uuid(), array['a'], 'Hello, ALPHA middle omega', pg_temp.rest())$$, '22023', 'Accepting suggestions cannot change the others', 'Or a displaced one');
select throws_ok($$select pg_temp.accept('editor', gen_random_uuid(), array['a'], 'Hello, alpha middle omega', pg_temp.item('a', 7, 'alpha', 'ALPHA') || pg_temp.rest(), pg_temp.away())$$, '22023', 'Accepting suggestions cannot change the others', 'Or keep the accepted one pending');
select throws_ok(format('select pg_temp.accept(''editor'', gen_random_uuid(), %L, ''Hello, ALPHA middle omega'', pg_temp.rest(), pg_temp.away())', ids), '22023', 'This suggestion is no longer pending', 'Or accept ' || what)
from (values (array['a', 'gone'], 'one that is not pending'), (array[]::text[], 'none'), (array['a', 'a'], 'one twice')) v(ids, what);
select throws_ok($$select pg_temp.accept('editor', gen_random_uuid(), array['a'], 'Hello, ALPHA middle omega', pg_temp.rest(), pg_temp.away(), expected => 1)$$, 'PT409', null, 'Or decide on an older look at the review');
select is(pg_temp.accept('editor', gen_random_uuid(), array['a'], 'Hello ALPHA middle omega', jsonb_build_array(pg_temp.item('e', 12, 'middle', 'Editor'), pg_temp.item('o', 19, 'omega', 'OMEGA')), pg_temp.away(), sequence => 1), '{"status": "retry"}'::jsonb, 'A note that moved on is read again');
reset role;
select is(pg_temp.state(), current_setting('test.state'), 'None of that changed anything');
select set_config('test.saves', (select coalesce(sum(c.uses), 0) from private.limit_counters c where c.user_id = pg_temp.person('editor') and c.name = 'saves_per_minute')::text, true);
set local role service_role;
create temp table answers as select pg_temp.accept('editor', '7c000000-0000-4000-8000-000000000001', array['a'], 'Hello, ALPHA middle omega', pg_temp.rest(), pg_temp.away()) as answer;
reset role;
select results_eq('select answer ->> ''status'', (answer ->> ''version'')::bigint, answer #>> ''{review,payload,base}'' from answers', $$values ('applied', (pg_temp.file()).version, 'Hello, ALPHA middle omega')$$, 'An editor accepts');
select results_eq($$select v.content, v.origin, v.author_id from public.file_versions v where v.file_id = pg_temp.file_id() order by v.version desc limit 2$$,
  $$values ('Hello, ALPHA middle omega', 'review', pg_temp.person('editor')), ('Hello, alpha middle omega', 'automatic', pg_temp.person('owner'))$$, 'The note has it as a version of its own, and what was typed before stays in one before it');
select is((pg_temp.stored()).base_version, (pg_temp.file()).version, 'The review stands on the text with it');
select is((pg_temp.stored()).suggestion_authors ->> 'o', pg_temp.person('commenter')::text, 'The others keep their authors');
select results_eq($$select d.actor_id, d.selected from public.note_review_decisions d where d.review_id = pg_temp.review() and d.action = 'accept'$$,
  $$values (pg_temp.person('editor'), jsonb_build_array(pg_temp.item('a', 6, 'alpha', 'ALPHA')))$$, 'One decision is recorded, by whoever made it');
select is((select c.uses from private.limit_counters c where c.user_id = pg_temp.person('editor') and c.name = 'saves_per_minute'), current_setting('test.saves')::integer + 1, 'Accepting counts as one save');
select set_config('test.state', pg_temp.state(), true);
set local role service_role;
create function pg_temp.again(who text, hash text default repeat('b', 64)) returns jsonb language sql as $$
  select pg_temp.accept(who, '7c000000-0000-4000-8000-000000000001', array['a'], 'Hello, ALPHA middle omega', pg_temp.rest(), pg_temp.away(), 4, null, hash, 2) $$;
select is((select pg_temp.again('editor') - 'review'), (select answer - 'review' from answers), 'A lost answer is given again');
select throws_ok($$select pg_temp.again('owner')$$, '22023', null, 'To nobody else');
select throws_ok($$select pg_temp.again('editor', repeat('c', 64))$$, '22023', null, 'A mutation id cannot be used for another request');
reset role;
select is(pg_temp.state(), current_setting('test.state'), 'And nothing happens twice');
select set_config('test.saving', (select d.mutation_id from public.note_review_decisions d where d.project_id = pg_temp.project() and d.action = 'save' order by d.id limit 1)::text, true);
select set_config('test.typing', (select u.mutation_id from private.live_note_updates u where u.file_id = pg_temp.file_id() and u.sequence = 1)::text, true);
set local role service_role;
select throws_ok($$select pg_temp.accept('owner', current_setting('test.typing')::uuid, array['e'], 'x', '[]', hash => repeat('a', 64))$$, '22023', null, 'Nor the id of something typed');
select throws_ok($$select pg_temp.accept('commenter', current_setting('test.saving')::uuid, array['o'], 'x', '[]')$$, '42501', null, 'Access comes first');
select throws_ok($$select pg_temp.accept('editor', current_setting('test.saving')::uuid, array['e'], 'x', '[]')$$, '22023', 'This mutation id was already used for a different change', 'Nor the id of a saved review');

-- Text saved outside the room comes first, as for typing.
set local role authenticated;
select pg_temp.act('owner');
savepoint outside;
select lives_ok($$select public.save_files(pg_temp.project(), gen_random_uuid(), format('[{"op":"put","path":"note.md","content":"Replaced","base_version":%s}]', (pg_temp.file()).version)::jsonb)$$, 'Someone saves outside the room');
set local role service_role;
select is(pg_temp.accept('editor', gen_random_uuid(), array['e'], 'Hello, ALPHA Editor omega', jsonb_build_array(pg_temp.item('o', 20, 'omega', 'OMEGA')), pg_temp.away()), '{"status": "behind"}'::jsonb, 'The room takes that in before a suggestion is accepted');
rollback to outside;

-- A displaced suggestion that found its words again can be accepted.
set local role service_role;
select is(pg_temp.accept('editor', gen_random_uuid(), array['m'], 'Hello, ALPHA MIDDLE omega', jsonb_build_array(pg_temp.item('o', 20, 'omega', 'OMEGA')), jsonb_build_array(pg_temp.lost('e', 'middle', 'Editor'))) ->> 'status', 'applied', 'A displaced one that has its words back is accepted');
reset role;
select is((pg_temp.file()).content, 'Hello, ALPHA MIDDLE omega', 'The note has it');
set local role authenticated;
select pg_temp.act('commenter');
select throws_ok($$select pg_temp.save_review(jsonb_build_array(pg_temp.item('a', 7, 'ALPHA', 'again'), pg_temp.item('o', 20, 'omega', 'OMEGA')))$$, '40001', null, 'A decided suggestion cannot be sent again');

-- Decline. It never touches the text.
select set_config('test.text', (pg_temp.file())::text || pg_temp.sequence(), true);
select pg_temp.act('viewer');
select throws_ok($$select pg_temp.reject('o')$$, '42501', null, 'A viewer cannot decline');
select pg_temp.act('other');
select throws_ok($$select pg_temp.reject('o')$$, '42501', null, 'Nor can a stranger');
select pg_temp.act('commenter');
select throws_ok($$select pg_temp.reject(null)$$, '42501', null, 'A commenter cannot decline everything');
select throws_ok($$select pg_temp.reject('e')$$, '42501', 'Only an editor can decide about another person’s suggestion', 'Or somebody else''s, also one without a place');
select throws_ok($$select pg_temp.reject('gone')$$, '22023', null, 'Or one that is not there');
select throws_ok($$select pg_temp.reject('o', 1)$$, '40001', null, 'Or on an older look at the review');
select throws_ok($$select public.decide_note_review(pg_temp.project(), pg_temp.review(), (pg_temp.stored()).version, gen_random_uuid(), 'accept', 'o')$$, '42501', null, 'And accepts nothing, not even their own');
select is(pg_temp.reject('o') -> 'file', 'null'::jsonb, 'They take back their own');
select pg_temp.act('editor');
select throws_ok($$select public.finish_note_review(pg_temp.project(), pg_temp.review(), (pg_temp.stored()).version, gen_random_uuid())$$, '22023', 'Accept or reject the remaining suggestions first', 'A suggestion without a place still waits for a decision');
select is(pg_temp.reject('e') #> '{review,displaced}', '[]'::jsonb, 'An editor declines it');
select is((pg_temp.file())::text || pg_temp.sequence(), current_setting('test.text'), 'Declining never touched the text');

-- What was decided stays decided, and a device that never heard its suggestion arrived can ask.
select pg_temp.act('commenter');
select is(public.get_note_review(pg_temp.project(), pg_temp.file_id(), array['a', 'o', 'never']) -> 'decided',
  '[{"id":"a","action":"accept","expected":"alpha","insert":"ALPHA"},{"id":"o","action":"reject","expected":"omega","insert":"OMEGA"}]'::jsonb, 'A device learns what was decided about the suggestions it still holds');
select is(public.get_note_review(pg_temp.project(), pg_temp.file_id(), array[]::text[]) -> 'decided', '[]'::jsonb, 'Asking about none answers none');
select is(public.get_note_review(pg_temp.project(), pg_temp.file_id()) ? 'decided', false, 'An app from before is answered as before');
select throws_ok($$select public.get_note_review(pg_temp.project(), pg_temp.file_id(), array(select n::text from generate_series(1, 513) n))$$, '22023', null, 'Nobody asks for everything at once');
select is(jsonb_array_length(public.get_note_review(pg_temp.project(), pg_temp.file_id(), array['a']) -> 'decided'), 1, who || case when agent then '''s agent' else '' end || ' reads decisions')
from (values ('owner', false), ('editor', false), ('viewer', false), ('viewer', true)) v(who, agent), lateral pg_temp.act(who, agent);
select pg_temp.act('other');
select throws_ok($$select public.get_note_review(pg_temp.project(), pg_temp.file_id(), array['a'])$$, '42501', null, 'Someone outside the project learns nothing about decisions');
select pg_temp.act('invited');
select throws_ok($$select public.get_note_review(pg_temp.project(), pg_temp.file_id(), array['a'])$$, '42501', null, 'Nor does someone who has not accepted');
select pg_temp.act('other');
select lives_ok($$select public.create_project('7b000000-0000-4000-8000-000000000009', 'Their own')$$, 'A stranger has a project');
select is(public.get_note_review('7b000000-0000-4000-8000-000000000009', pg_temp.file_id(), array['a']), '{"review": null, "decided": []}'::jsonb, 'A note of another project is not there in theirs');
set local role service_role;
select throws_ok($$select public.rebase_note_review('7b000000-0000-4000-8000-000000000009', pg_temp.review(), pg_temp.person('other'), 1, 1, '[]', '[]')$$, '42501', null, 'Its review cannot be moved through it');
select throws_ok($$select public.accept_live_suggestions('7b000000-0000-4000-8000-000000000009', pg_temp.file_id(), pg_temp.session(), pg_temp.person('other'), null, 1, gen_random_uuid(), repeat('a', 64), '', 'AAA=', 'x', '{}', pg_temp.review(), 1, array['a'], '[]', '[]')$$, '42501', null, 'Or accepted');
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok(call, '42501', null, 'Someone who is not signed in cannot ' || call)
from unnest(array['select public.get_note_review(null, null, null)', 'select public.rebase_note_review(null, null, null, null, null, null, null)',
  'select public.accept_live_suggestions(null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null)']) call;
set local role authenticated;
select pg_temp.act('owner', true);
select throws_ok($$select pg_temp.rebase('owner', '[]')$$, '42501', null, 'An agent moves nothing itself');
select throws_ok($$select pg_temp.accept('owner', gen_random_uuid(), array['a'], 'x', '[]')$$, '42501', null, 'And accepts nothing itself');
select throws_ok($$delete from public.note_review_decisions$$, '42501', null, 'Nor removes a decision');

-- An empty review can be finished; a closed one moves no more.
select pg_temp.act('editor');
select lives_ok($$select public.finish_note_review(pg_temp.project(), pg_temp.review(), (pg_temp.stored()).version, gen_random_uuid())$$, 'The review is finished');
reset role;
select pg_temp.typed('owner', 'Typed after it'); select pg_temp.pause();
set local role service_role;
select throws_ok($$select pg_temp.rebase('editor', '[]')$$, 'PT409', null, 'It stays where it was then');
select throws_ok($$select pg_temp.accept('editor', gen_random_uuid(), array['a'], 'x', '[]')$$, 'PT409', null, 'And nothing in it can be accepted');

-- The switch off, with a review the note has moved on from.
set local role authenticated;
select pg_temp.act('commenter');
create function pg_temp.second() returns uuid language sql immutable as $$ select '7b000000-0000-4000-8000-000000000003'::uuid $$;
select lives_ok($$select public.save_note_review(pg_temp.project(), pg_temp.file_id(), pg_temp.second(), null, (pg_temp.file()).version, gen_random_uuid(),
  jsonb_build_object('base', (pg_temp.file()).content, 'suggestions', jsonb_build_array(pg_temp.item('t', 0, 'Typed', 'Written'), pg_temp.item('u', 12, 'it', 'that'))))$$, 'A new review');
reset role;
select pg_temp.typed('owner', 'Now typed after it'); select pg_temp.pause();
set local role service_role;
select is(public.rebase_note_review(pg_temp.project(), pg_temp.second(), pg_temp.person('commenter'), 1, (pg_temp.file()).version, jsonb_build_array(pg_temp.item('u', 16, 'it', 'that')), jsonb_build_array(pg_temp.lost('t', 'Typed', 'Written'))) ->> 'status', 'applied', 'One of its suggestions is displaced');
reset role;
update private.live_settings set enabled = false;
set local role service_role;
select throws_ok($$select public.rebase_note_review(pg_temp.project(), pg_temp.second(), pg_temp.person('owner'), 2, (pg_temp.file()).version, '[]', '[]')$$, 'PT409', 'Live editing is off for this project', 'With live editing off nothing is moved');
select throws_ok($$select pg_temp.accept('owner', gen_random_uuid(), array['a'], 'x', '[]')$$, 'PT409', 'Live editing is off for this project', 'Or accepted on live text');
set local role authenticated;
create function pg_temp.decide(expected bigint, decision text, id text) returns jsonb language sql as $$ select public.decide_note_review(pg_temp.project(), pg_temp.second(), expected, gen_random_uuid(), decision, id) $$;
select throws_ok($$select pg_temp.decide(2, 'reject', 'u')$$, '42501', 'Changing this project needs editor access', 'A commenter declines nothing then');
select pg_temp.act('editor');
select throws_ok($$select pg_temp.decide(2, 'accept', 't')$$, '22023', null, 'A displaced one is never applied');
select is(pg_temp.decide(2, 'accept', null) #>> '{file,content}', 'Now typed after that', 'The ordinary way accepts what has a place');
select is((select v.origin from public.file_versions v where v.file_id = pg_temp.file_id() order by v.version desc limit 1), 'review', 'And history says so');
select is(jsonb_array_length((select r.displaced from public.note_reviews r where r.id = pg_temp.second())), 1, 'The displaced one waits');
select is(pg_temp.decide(3, 'reject', null) #> '{review,displaced}', '[]'::jsonb, 'And declining all declines it');
select lives_ok($$select public.finish_note_review(pg_temp.project(), pg_temp.second(), 4, gen_random_uuid())$$, 'So an app from before can finish the review');

-- An app from before does not know that a suggestion can be without a place. With live editing off it can still finish such a review, and nothing is lost.
select pg_temp.act('commenter');
create function pg_temp.third() returns uuid language sql immutable as $$ select '7b000000-0000-4000-8000-000000000004'::uuid $$;
create function pg_temp.finish_third(expected bigint, mutation uuid default gen_random_uuid()) returns jsonb language sql as $$ select public.finish_note_review(pg_temp.project(), pg_temp.third(), expected, mutation) $$;
select lives_ok($$select public.save_note_review(pg_temp.project(), pg_temp.file_id(), pg_temp.third(), null, (pg_temp.file()).version, gen_random_uuid(),
  jsonb_build_object('base', (pg_temp.file()).content, 'suggestions', jsonb_build_array(pg_temp.item('x', 0, 'Now', 'Then'), pg_temp.item('y', 4, 'typed', 'written'))))$$, 'A third review');
reset role;
update private.live_settings set enabled = true;
select is(private.append_live_note(pg_temp.project(), n.file_id, n.session_id, pg_temp.person('owner'), null, n.sequence, gen_random_uuid(), repeat('a', 64), '', 'AAA=', (pg_temp.file()).content, '{}', take_in_version => (pg_temp.file()).version) ->> 'status',
  'applied', 'With live editing on again the room takes in what was accepted without it') from private.live_notes n where n.file_id = pg_temp.file_id();
select pg_temp.typed('owner', 'Other words'); select pg_temp.pause();
set local role service_role;
select is(public.rebase_note_review(pg_temp.project(), pg_temp.third(), pg_temp.person('commenter'), 1, (pg_temp.file()).version, '[]', jsonb_build_array(pg_temp.lost('x', 'Now', 'Then'), pg_temp.lost('y', 'typed', 'written'))) ->> 'status', 'applied', 'All of its suggestions are displaced');
set local role authenticated;
select pg_temp.act('editor');
select throws_ok($$select pg_temp.finish_third(2)$$, '22023', 'Accept or reject the remaining suggestions first', 'While the note is live they wait for a decision');
reset role;
update private.live_settings set enabled = false;
set local role authenticated;
select pg_temp.act('commenter');
select throws_ok($$select pg_temp.finish_third(2)$$, '42501', null, 'A commenter cannot finish');
select pg_temp.act('editor');
select lives_ok($$select pg_temp.finish_third(2, '7c000000-0000-4000-8000-000000000003')$$, 'With live editing off it can be finished');
select is(pg_temp.finish_third(2, '7c000000-0000-4000-8000-000000000003') #>> '{review,status}', 'closed', 'And asking again after a lost answer says so');
reset role;
select results_eq($$select d.action, d.actor_id, d.selected from public.note_review_decisions d where d.review_id = pg_temp.third() and d.action <> 'save' order by d.id$$,
  $$values ('reject', pg_temp.person('editor'), jsonb_build_array(pg_temp.lost('x', 'Now', 'Then'), pg_temp.lost('y', 'typed', 'written'))), ('finish', pg_temp.person('editor'), '[]'::jsonb)$$, 'Their words stay with the decision to decline them');
select is((select r.displaced from public.note_reviews r where r.id = pg_temp.third()), '[]'::jsonb, 'And none waits in the finished review');
set local role authenticated;
select pg_temp.act('commenter');
select is(jsonb_array_length(public.get_note_review(pg_temp.project(), pg_temp.file_id(), array['x', 'y']) -> 'decided'), 2, 'Whoever wrote them can still ask');

-- Placed and displaced suggestions together are at most as many as can lose their place, so a review can always follow its note.
reset role;
update private.live_settings set enabled = true;
select pg_temp.typed('owner', repeat('ab', 300)); select pg_temp.pause();
set local role authenticated;
select pg_temp.act('commenter');
create function pg_temp.fourth() returns uuid language sql immutable as $$ select '7b000000-0000-4000-8000-000000000005'::uuid $$;
create function pg_temp.many(prefix text, how_many integer) returns jsonb language sql immutable as $$ select jsonb_agg(pg_temp.item(prefix || n, n * 2, 'a', 'c') order by n) from generate_series(0, how_many - 1) n $$;
create function pg_temp.save_fourth(expected bigint, suggestions jsonb) returns jsonb language sql as $$
  select public.save_note_review(pg_temp.project(), pg_temp.file_id(), pg_temp.fourth(), expected, (pg_temp.file()).version, gen_random_uuid(), jsonb_build_object('base', (pg_temp.file()).content, 'suggestions', suggestions)) $$;
create function pg_temp.lose_all(expected bigint) returns text language sql as $$
  select public.rebase_note_review(pg_temp.project(), pg_temp.fourth(), pg_temp.person('commenter'), expected, (pg_temp.file()).version, '[]', current_setting('test.lost')::jsonb) ->> 'status' $$;
create function pg_temp.all_lost() returns text language sql as $$
  select set_config('test.lost', jsonb_agg(d.value - array['from','to'] || '{"before":"","after":""}'::jsonb)::text, true) from public.note_reviews r, jsonb_array_elements((r.payload -> 'suggestions') || r.displaced) d where r.id = pg_temp.fourth() $$;
select lives_ok($$select pg_temp.save_fourth(null, pg_temp.many('p', 200))$$, 'A review with 200 suggestions');
reset role;
select pg_temp.typed('owner', repeat('ab', 299)); select pg_temp.pause(); select pg_temp.all_lost();
set local role service_role;
select is(pg_temp.lose_all(1), 'applied', 'All of them lose their place');
set local role authenticated;
select throws_ok($$select pg_temp.save_fourth(2, pg_temp.many('q', 57))$$, '22023', 'A review holds at most 256 suggestions', '57 more are too many');
select lives_ok($$select pg_temp.save_fourth(2, pg_temp.many('q', 56))$$, '56 more are not');
reset role;
select pg_temp.typed('owner', repeat('ab', 298)); select pg_temp.pause(); select pg_temp.all_lost();
set local role service_role;
select is(pg_temp.lose_all(3), 'applied', 'And all of those can lose their place too');

-- An accepted suggestion stays accepted when its review is finished: the same one cannot come back in the next review of the live note.
set local role authenticated;
select pg_temp.act('editor');
select lives_ok($$select public.decide_note_review(pg_temp.project(), pg_temp.fourth(), 4, gen_random_uuid(), 'reject')$$, 'The review is emptied');
select lives_ok($$select public.finish_note_review(pg_temp.project(), pg_temp.fourth(), 5, gen_random_uuid())$$, 'And finished');
select pg_temp.act('commenter');
create function pg_temp.save_fifth(expected bigint, suggestions jsonb) returns jsonb language sql as $$
  select public.save_note_review(pg_temp.project(), pg_temp.file_id(), '7b000000-0000-4000-8000-000000000006', expected, (pg_temp.file()).version, gen_random_uuid(), jsonb_build_object('base', (pg_temp.file()).content, 'suggestions', suggestions)) $$;
select throws_ok($$select pg_temp.save_fifth(null, jsonb_build_array(pg_temp.item('m', 0, 'a', 'c')))$$, '40001', null, 'An accepted suggestion does not begin another review');
select lives_ok($$select pg_temp.save_fifth(null, jsonb_build_array(pg_temp.item('p1', 0, 'a', 'c')))$$, 'One declined in a finished review can be suggested again, as from an exported copy');
select throws_ok($$select pg_temp.save_fifth(1, jsonb_build_array(pg_temp.item('p1', 0, 'a', 'c'), pg_temp.item('m', 2, 'a', 'c')))$$, '40001', null, 'Nor is an accepted one added to it');
reset role;
update private.live_settings set enabled = false;
set local role authenticated;
select lives_ok($$select pg_temp.save_fifth(1, jsonb_build_array(pg_temp.item('p1', 0, 'a', 'c'), pg_temp.item('m', 2, 'a', 'c')))$$, 'With live editing off suggesting is as it always was');
reset role;
select * from finish();
rollback;
