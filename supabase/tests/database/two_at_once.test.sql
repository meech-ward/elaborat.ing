-- Two people, or two tabs of one person, at the same moment: neither may end in
-- a deadlock. Each pair is held at the point where their locks cross, so the
-- outcome does not depend on timing.
-- Unlike the other tests this one needs connections of its own (dblink), which
-- commit. It removes what it added at the end.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
select no_plan();

create function pg_temp.person(who text) returns uuid language sql immutable as $$
  select ('91000000-0000-4000-8000-' || lpad(case who when 'owner' then '1' when 'editor' then '2' else right(who, 1) || '0' end, 12, '0'))::uuid
$$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '92000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.review(n int) returns uuid language sql immutable as $$ select ('93000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

select dblink_connect(name, format('host=%s port=%s dbname=%s user=postgres password=postgres', host(inet_server_addr()), current_setting('port'), current_database()))
from unnest(array['setup', 'first', 'second', 'holder']) name;
-- Two at once must not end in a wait that never ends either.
select dblink_exec(name, 'set statement_timeout = ''20s''') from unnest(array['setup', 'first', 'second', 'holder']) name;
create temp table pids as
  select name, (select pid from dblink(name, 'select pg_backend_pid()') as t(pid int)) as pid from unnest(array['first', 'second']) name;

-- One request, as the Data API makes it: a transaction of its own, as `who`.
create function pg_temp.request(connection text, who text, query text) returns void language plpgsql as $$
begin
  perform dblink_exec(connection, 'begin');
  if who is not null then
    perform * from dblink(connection, format('select set_config(''request.jwt.claims'', %L, true)', jsonb_build_object('sub', pg_temp.person(who), 'role', 'authenticated'))) as t(x text);
    perform dblink_exec(connection, 'set local role authenticated');
  end if;
  perform dblink_send_query(connection, query);
end;
$$;
-- Until the request waits for a lock, or has its answer.
create function pg_temp.waits(connection text) returns boolean language plpgsql as $$
begin
  for i in 1..500 loop
    if cardinality(pg_blocking_pids((select pid from pids where name = connection))) > 0 then return true; end if;
    if dblink_is_busy(connection) = 0 then return false; end if;
    perform pg_sleep(0.01);
  end loop;
  return null;
end;
$$;
-- 'OK', or the message the request failed with.
create function pg_temp.answer(connection text) returns text language plpgsql as $$
declare
  message text;
begin
  perform * from dblink_get_result(connection, false) as t(x text);
  message := split_part(regexp_replace(dblink_error_message(connection), '^ERROR:\s+', ''), E'\n', 1);
  perform * from dblink_get_result(connection, false) as t(x text);
  perform dblink_exec(connection, case when message = 'OK' then 'commit' else 'rollback' end);
  return message;
end;
$$;
create function pg_temp.setup(query text) returns text language sql as $$ select x from dblink('setup', query) as t(x text) $$;
create function pg_temp.file_id(note text) returns uuid language sql as $$
  select v.file_id from public.file_versions v where v.project_id = pg_temp.project() and v.path = note order by v.version limit 1
$$;
create function pg_temp.save(changes jsonb) returns text language sql as $$
  select format('select public.save_files(%L, gen_random_uuid(), %L)::text', pg_temp.project(), changes)
$$;
-- `who` typed in a note: a room with text that is no version yet.
create function pg_temp.typed(who text, note text) returns void language sql as $$
  select dblink_exec('setup', format($q$
    insert into private.live_notes (file_id, project_id, session_id, seed_version, sequence, snapshot, prepared_source, saved_version, unsaved_since, last_actor_id)
    select f.id, f.project_id, gen_random_uuid(), f.version, 1, 'AA==', f.content || 'typed', f.version, now(), %1$L
    from public.project_files f where f.id = %2$L
    on conflict (file_id) do update set session_id = excluded.session_id, sequence = 1, saved_sequence = 0, prepared_source = excluded.prepared_source,
      saved_version = excluded.saved_version, unsaved_since = now(), last_actor_id = excluded.last_actor_id, updated_at = now();
    insert into private.live_note_updates (file_id, session_id, sequence, mutation_id, request_hash, update_data, actor_id, label)
    select n.file_id, n.session_id, 1, gen_random_uuid(), repeat('a', 64), 'AQ==', %1$L, 'Typing' from private.live_notes n where n.file_id = %2$L;
    update public.projects set content_bytes = content_bytes + 5 where id = %3$L
  $q$, pg_temp.person(who), pg_temp.file_id(note), pg_temp.project()))
$$;

select dblink_exec('setup', format($q$
  insert into auth.users (id, email) select id, id || '@example.test' from unnest(%L::uuid[]) id;
  insert into public.projects (id, owner_id, title) values (%L, %L, 'Two at once');
  insert into private.live_settings (enabled) values (true)
$q$, array(select pg_temp.person(who) from unnest(array['owner', 'editor', 'leaver1', 'leaver2', 'leaver3', 'leaver4']) who), pg_temp.project(), pg_temp.person('owner')));
select dblink_exec('setup', format('insert into public.project_members (project_id, user_id, role, accepted_at) values (%L, %L, ''editor'', now())', pg_temp.project(), pg_temp.person(who)))
from unnest(array['editor', 'leaver1', 'leaver2', 'leaver3', 'leaver4']) who;
select pg_temp.request('first', 'owner', pg_temp.save('[{"op":"put","path":"a.md","content":"A\n"},{"op":"put","path":"b.md","content":"B\n"},
  {"op":"put","path":"c.md","content":"C\n"},{"op":"put","path":"d.md","content":"D\n"}]'));
select is(pg_temp.answer('first'), 'OK', 'A project with four notes');

-- Two saves that find a timer off: the second does not wait for the first to end.
-- The check that runs once a minute would change the timer in between.
select pg_temp.setup('select cron.alter_job(jobid, active => false)::text from cron.job where jobname = ''check-timers''');
select pg_temp.setup('select cron.alter_job(jobid, active => false)::text from cron.job where jobname = ''process-file-passages''');
select pg_temp.request('first', null, 'select private.start_timer(''process-file-passages'')::text');
select ok(not pg_temp.waits('first'), 'A save turns the timer on');
select pg_temp.request('second', null, 'select private.start_timer(''process-file-passages'')::text');
select ok(not pg_temp.waits('second'), 'Another does not wait for it');
select is(pg_temp.answer('second'), 'OK', 'and is done before the first');
select is(pg_temp.answer('first'), 'OK', 'The first is done');
select is((select active from cron.job where jobname = 'process-file-passages'), true, 'The timer is on');
-- Something else holds the timer's row for longer than a save may wait.
select pg_temp.setup('select cron.alter_job(jobid, active => false)::text from cron.job where jobname = ''process-file-passages''');
select dblink_exec('holder', 'begin');
select * from dblink('holder', 'select cron.alter_job(jobid, active => false)::text from cron.job where jobname = ''process-file-passages''') as t(x text);
select dblink_exec('first', 'set lock_timeout = ''200ms''; set client_min_messages = error');
select pg_temp.request('first', null, 'select private.start_timer(''process-file-passages'')::text');
select ok(pg_temp.waits('first'), 'A save finds the timer locked');
select is(pg_temp.answer('first'), 'OK', 'and goes on without it');
select dblink_exec('holder', 'rollback');
select dblink_exec('first', 'reset lock_timeout; reset client_min_messages');
select pg_temp.setup('select cron.alter_job(jobid, active => true)::text from cron.job where jobname = ''check-timers''');

-- One person, two tabs: whatever counts as a save takes the person's counter
-- first and the project after it. Someone else holds the project for a moment.
create function pg_temp.crossed(first_query text, second_query text, what text) returns setof text language plpgsql as $$
begin
  perform dblink_exec('holder', 'begin');
  perform * from dblink('holder', format('select 1 from public.projects where id = %L for update', pg_temp.project())) as t(x int);
  perform pg_temp.request('first', case when first_query !~ 'append_live_note' then 'editor' end, first_query);
  return next ok(pg_temp.waits('first'), what || ': the first waits for the project');
  perform pg_temp.request('second', 'editor', second_query);
  return next ok(pg_temp.waits('second'), 'The second waits too');
  perform dblink_exec('holder', 'commit');
  return next is(pg_temp.answer('first'), 'OK', 'The first is done');
  return next is(pg_temp.answer('second'), 'OK', 'And the second');
end;
$$;
create function pg_temp.new_review(n int) returns text language plpgsql as $$
begin
  perform pg_temp.request('first', 'editor', format('select public.save_note_review(%L, %L, %L, null, %s, gen_random_uuid(), %L)::text', pg_temp.project(), pg_temp.file_id('a.md'), pg_temp.review(n),
    (select version from public.project_files where id = pg_temp.file_id('a.md')),
    jsonb_build_object('base', (select content from public.project_files where id = pg_temp.file_id('a.md')), 'suggestions', '[{"id":"s","from":0,"to":0,"expected":"","insert":"x"},{"id":"t","from":1,"to":1,"expected":"","insert":"y"}]'::jsonb)));
  return pg_temp.answer('first');
end;
$$;
create function pg_temp.decide(n int, version int, decision text, suggestion text) returns text language sql as $$
  select format('select public.decide_note_review(%L, %L, %s, gen_random_uuid(), %L, %L)::text', pg_temp.project(), pg_temp.review(n), version, decision, suggestion)
$$;
select is(pg_temp.new_review(1), 'OK', 'A review with two suggestions');
select pg_temp.typed('editor', 'b.md');
select pg_temp.crossed(pg_temp.decide(1, 1, 'accept', 's'), format('select public.save_live_note(%L, %L)::text', pg_temp.project(), pg_temp.file_id('b.md')),
  'Accepting a suggestion while a tab saves what was typed');
select pg_temp.crossed(pg_temp.decide(1, 2, 'reject', 't'), pg_temp.save('[{"op":"put","path":"new.md","content":"New"}]'), 'Rejecting one during an ordinary save');
select pg_temp.crossed(format('select public.append_live_note(%L, %L, %L, %L, ''agent-1'', 1, gen_random_uuid(), repeat(''b'', 64), ''Edit'', ''AQ=='', ''By an agent'', array[7]::bigint[])::text',
    pg_temp.project(), pg_temp.file_id('b.md'), (select session_id from private.live_notes where file_id = pg_temp.file_id('b.md')), pg_temp.person('editor')),
  pg_temp.save('[{"op":"put","path":"newer.md","content":"New"}]'), 'Their agent''s edit during an ordinary save');

-- An account is deleted while someone else's request saves what that person
-- typed. The deletion has the person's row and is held just before it comes to
-- the note, at another file they saved last.
create function pg_temp.leaves(who text, note text, act text, query text, what text, typist text default null) returns setof text language plpgsql as $$
begin
  perform pg_temp.typed(coalesce(typist, who), note);
  -- Long enough ago for the job.
  perform dblink_exec('setup', 'update private.live_notes set updated_at = now() - interval ''1 minute''');
  perform pg_temp.setup(format('update public.project_files set updated_by = %L where id = %L returning ''''', pg_temp.person(who), pg_temp.file_id('d.md')));
  perform dblink_exec('holder', 'begin');
  perform * from dblink('holder', format('select 1 from public.project_files where id = %L for update', pg_temp.file_id('d.md'))) as t(x int);
  perform pg_temp.request('second', null, format('delete from auth.users where id = %L returning id::text', pg_temp.person(who)));
  return next ok(pg_temp.waits('second'), what || ': the deletion is under way');
  perform pg_temp.request('first', act, query);
  perform pg_temp.waits('first');
  perform dblink_exec('holder', 'commit');
  return next is(pg_temp.answer('second'), 'OK', 'The account is deleted');
  return next is(pg_temp.answer('first'), 'OK', 'And the other request is done');
  return next is_empty(format('select 1 from auth.users where id = %L', pg_temp.person(who)), 'Nothing is left of the account');
end;
$$;
select pg_temp.leaves('leaver1', 'c.md', 'owner', format('select public.save_live_note(%L, %L)::text', pg_temp.project(), pg_temp.file_id('c.md')), 'Someone saves the note');
select is((select f.content from public.project_files f where f.id = pg_temp.file_id('c.md')), E'C\ntyped', 'With what the person typed');
select pg_temp.leaves('leaver2', 'c.md', null, 'select private.sweep_live_notes()::text', 'The job runs');
select is(pg_temp.setup('select private.sweep_live_notes()::text'), '', 'It comes back a minute later');
select is((select f.content from public.project_files f where f.id = pg_temp.file_id('c.md')), E'C\ntypedtyped', 'And has saved the text at the latest then');
select pg_temp.leaves('leaver3', 'c.md', 'owner', format('select public.archive_project(%L)::text', pg_temp.project()), 'The project is archived');
select is((select f.content from public.project_files f where f.id = pg_temp.file_id('c.md')), E'C\ntypedtypedtyped', 'With its text');
select pg_temp.request('first', 'owner', format('select public.unarchive_project(%L)::text', pg_temp.project()));
select is(pg_temp.answer('first'), 'OK', 'And back');

-- The person who leaves typed in the version that someone else's typing goes into.
select pg_temp.request('first', 'owner', pg_temp.save('[{"op":"put","path":"e.md","content":"E\n"}]'));
select is(pg_temp.answer('first'), 'OK', 'A fifth note');
select pg_temp.typed('leaver4', 'e.md');
select pg_temp.request('first', 'owner', format('select public.save_live_note(%L, %L)::text', pg_temp.project(), pg_temp.file_id('e.md')));
select is(pg_temp.answer('first'), 'OK', 'Someone typed');
select set_config('test.count', (select count(*) from public.file_versions v where v.file_id = pg_temp.file_id('e.md'))::text, true);
select pg_temp.leaves('leaver4', 'e.md', 'owner', format('select public.save_live_note(%L, %L)::text', pg_temp.project(), pg_temp.file_id('e.md')), 'The stretch goes on', 'editor');
select is((select count(*) from public.file_versions v where v.file_id = pg_temp.file_id('e.md')), current_setting('test.count')::bigint, 'It is still one version');
select is((select array_agg(coalesce(c.user_id::text, 'gone') order by c.place) from public.project_files f join public.file_version_coauthors c on c.file_id = f.id and c.version = f.version
  where f.id = pg_temp.file_id('e.md')), array['gone'], 'With an empty place for them');

-- What the live-notes function sends about one note, and what comes of it. The
-- first request is done and not committed when the second arrives, so the
-- second always meets what the first did.
create function pg_temp.room(note text) returns private.live_notes language sql as $$ select n from private.live_notes n where n.file_id = pg_temp.file_id(note) $$;
create function pg_temp.file(note text) returns public.project_files language sql as $$ select f from public.project_files f where f.id = pg_temp.file_id(note) $$;
create function pg_temp.stored(n int) returns public.note_reviews language sql as $$ select r from public.note_reviews r where r.id = pg_temp.review(n) $$;
create function pg_temp.type(who text, note text, source text) returns text language sql as $$
  select format('select public.append_live_note(%L, %L, %L, %L, null, %s, gen_random_uuid(), repeat(''c'', 64), ''Typing'', ''AQ=='', %L, ''{}''::bigint[])::text',
    pg_temp.project(), pg_temp.file_id(note), (pg_temp.room(note)).session_id, pg_temp.person(who), (pg_temp.room(note)).sequence, source)
$$;
create function pg_temp.pause(note text) returns text language sql as $$ select format('select public.save_live_note(%L, %L)::text', pg_temp.project(), pg_temp.file_id(note)) $$;
-- The review of a note that says "one two" has "one" to "ONE" and "two" to "TWO"; "one" is accepted.
create function pg_temp.accepting(n int, note text, mutation uuid default gen_random_uuid()) returns text language sql as $$
  select format('select (public.accept_live_suggestions(%L, %L, %L, %L, null, %s, %L, repeat(''d'', 64), ''Accepted'', ''AQ=='', ''ONE two'', ''{}''::bigint[], %L, %s, array[''s''], %L, ''[]'') - ''review'')::text',
    pg_temp.project(), pg_temp.file_id(note), (pg_temp.room(note)).session_id, pg_temp.person('owner'), (pg_temp.room(note)).sequence, mutation, pg_temp.review(n), (pg_temp.stored(n)).version,
    '[{"id":"t","from":4,"to":7,"expected":"two","insert":"TWO"}]')
$$;
create function pg_temp.moving(n int, note text) returns text language sql as $$
  select format('select public.rebase_note_review(%L, %L, %L, %s, %s, %L, ''[]'') ->> ''status''', pg_temp.project(), pg_temp.review(n), pg_temp.person('editor'), (pg_temp.stored(n)).version, (pg_temp.file(note)).version,
    '[{"id":"s","from":0,"to":3,"expected":"one","insert":"ONE"},{"id":"t","from":4,"to":7,"expected":"two","insert":"TWO"}]')
$$;
-- The answer itself, or the message the request failed with.
create function pg_temp.outcome(connection text) returns text language plpgsql as $$
declare
  value text;
  message text;
begin
  select x into value from dblink_get_result(connection, false) as t(x text);
  message := split_part(regexp_replace(dblink_error_message(connection), '^ERROR:\s+', ''), E'\n', 1);
  perform * from dblink_get_result(connection, false) as t(x text);
  perform dblink_exec(connection, case when message = 'OK' then 'commit' else 'rollback' end);
  return case when message = 'OK' then value else message end;
end;
$$;
create function pg_temp.meets(first_who text, first_query text, second_who text, second_query text, out first text, out second text, out waited boolean) language plpgsql as $$
begin
  perform pg_temp.request('first', first_who, first_query);
  if pg_temp.waits('first') then raise exception 'The first request should not wait'; end if;
  perform pg_temp.request('second', second_who, second_query);
  waited := pg_temp.waits('second');
  first := pg_temp.outcome('first');
  second := pg_temp.outcome('second');
end;
$$;
-- A note of its own for each pair: "one two", typed live and saved, with an open review on it.
create function pg_temp.reviewed(n int) returns text language plpgsql as $$
declare
  note text := 'review' || n || '.md';
begin
  perform pg_temp.request('first', 'owner', pg_temp.save(jsonb_build_array(jsonb_build_object('op', 'put', 'path', note, 'content', 'one two'))));
  if pg_temp.answer('first') <> 'OK' then raise exception 'No note'; end if;
  perform dblink_exec('setup', format('insert into private.live_notes (file_id, project_id, session_id, seed_version, snapshot, prepared_source, saved_version)
    select f.id, f.project_id, gen_random_uuid(), f.version, ''AA=='', f.content, f.version from public.project_files f where f.id = %L', pg_temp.file_id(note)));
  perform pg_temp.request('first', 'editor', format('select public.save_note_review(%L, %L, %L, null, %s, gen_random_uuid(), %L)::text', pg_temp.project(), pg_temp.file_id(note), pg_temp.review(n), (pg_temp.file(note)).version,
    '{"base":"one two","suggestions":[{"id":"s","from":0,"to":3,"expected":"one","insert":"ONE"},{"id":"t","from":4,"to":7,"expected":"two","insert":"TWO"}]}'));
  if pg_temp.answer('first') <> 'OK' then raise exception 'No review'; end if;
  return note;
end;
$$;
create function pg_temp.decisions(n int) returns text[] language sql as $$
  select coalesce(array_agg(d.action || ' ' || (s ->> 'id') order by d.id), '{}') from public.note_review_decisions d cross join lateral jsonb_array_elements(d.selected) s
  where d.review_id = pg_temp.review(n) and d.action <> 'save'
$$;

select pg_temp.reviewed(n) from generate_series(11, 18) n;
select results_eq($$select waited, first::jsonb ->> 'status', second from pg_temp.meets(null, pg_temp.type('editor', 'review11.md', 'one two three'), null, pg_temp.accepting(11, 'review11.md'))$$,
  $$values (true, 'applied', '{"status": "retry"}')$$, 'Accepting waits for typing, then reads the note again');
select is(pg_temp.decisions(11), array[]::text[], 'Nothing is decided');
select results_eq($$select waited, first::jsonb ->> 'status', second from pg_temp.meets(null, pg_temp.accepting(12, 'review12.md'), null, pg_temp.type('editor', 'review12.md', 'one two three'))$$,
  $$values (true, 'applied', '{"status": "retry"}')$$, 'Typing waits for accepting, and then for its text');
select is((pg_temp.file('review12.md')).content, 'ONE two', 'The accepted suggestion is in the note');
select results_eq($$select waited, first::jsonb ->> 'status', second from pg_temp.meets(null, pg_temp.accepting(13, 'review13.md'), null, pg_temp.accepting(13, 'review13.md'))$$,
  $$values (true, 'applied', 'These suggestions changed. Look at them again.')$$, 'Of two people who accept one suggestion, one does');
select is(pg_temp.decisions(13), array['accept s'], 'It is decided once');
select results_eq($$select waited, first = second from pg_temp.meets(null, pg_temp.accepting(14, 'review14.md', '94000000-0000-4000-8000-000000000001'), null, pg_temp.accepting(14, 'review14.md', '94000000-0000-4000-8000-000000000001'))$$,
  $$values (true, true)$$, 'One request that arrives twice gets one answer');
select is(pg_temp.decisions(14), array['accept s'], 'And decides once');
select results_eq($$select waited, first::jsonb ->> 'status', second from pg_temp.meets(null, pg_temp.accepting(15, 'review15.md'), 'editor', pg_temp.decide(15, 1, 'reject', 's'))$$,
  $$values (true, 'applied', 'This shared review changed. Reload it before deciding.')$$, 'Whoever declines what was just accepted is told');
select is(pg_temp.decisions(15), array['accept s'], 'The first decision is final');
select results_eq($$select waited, second from pg_temp.meets('editor', pg_temp.decide(16, 1, 'reject', 's'), null, pg_temp.accepting(16, 'review16.md'))$$,
  $$values (true, 'These suggestions changed. Look at them again.')$$, 'And so is whoever accepts what was just declined');
select is((pg_temp.file('review16.md')).content || (pg_temp.room('review16.md')).prepared_source, 'one twoone two', 'A declined suggestion is not in the note');
select results_eq($$select waited, first::jsonb ->> 'status', second from pg_temp.meets(null, pg_temp.accepting(17, 'review17.md'), null, pg_temp.moving(17, 'review17.md'))$$,
  $$values (true, 'applied', 'applied')$$, 'Moving a review that accepting has moved is done already');
select is((pg_temp.stored(17)).payload #>> '{base}', 'ONE two', 'And keeps what accepting did');
-- Saved outside the room, so there is something to move to.
select pg_temp.request('first', 'owner', pg_temp.save(jsonb_build_array(jsonb_build_object('op', 'put', 'path', 'review18.md', 'content', 'one two!', 'base_version', (pg_temp.file('review18.md')).version))));
select is(pg_temp.answer('first'), 'OK', 'A note is saved again');
select results_eq($$select waited, first, second from pg_temp.meets(null, pg_temp.moving(18, 'review18.md'), null, pg_temp.accepting(18, 'review18.md'))$$,
  $$values (true, 'applied', 'These suggestions changed. Look at them again.')$$, 'Accepting looks again at a review that was just moved');

-- A version of typing against someone who needs it to stay as it is.
select pg_temp.request('first', 'owner', pg_temp.save('[{"op":"put","path":"typing.md","content":"Start"}]'));
select is(pg_temp.answer('first'), 'OK', 'Another note');
select dblink_exec('setup', format('insert into public.comment_threads (id, project_id, file_id, anchor, created_by, file_version) values (''95000000-0000-4000-8000-000000000001'', %L, %L, ''{"kind":"document"}'', %L, 1)',
  pg_temp.project(), pg_temp.file_id('typing.md'), pg_temp.person('owner')));
create function pg_temp.linking(version bigint) returns text language sql as $$
  select format('select public.reply_comment(''95000000-0000-4000-8000-000000000001'', gen_random_uuid(), ''Done'', %s) -> ''comment'' ->> ''file_version''', version)
$$;
create function pg_temp.version_text(version bigint) returns text language sql as $$ select v.content from public.file_versions v where v.file_id = pg_temp.file_id('typing.md') and v.version = version_text.version $$;
create function pg_temp.do(who text, query text) returns text language plpgsql as $$ begin perform pg_temp.request('first', who, query); return pg_temp.answer('first'); end; $$;
select pg_temp.typed('editor', 'typing.md');
select is(pg_temp.do('editor', pg_temp.pause('typing.md')), 'OK', 'A stretch begins');
select is(pg_temp.do(null, pg_temp.type('editor', 'typing.md', 'Starttyped, and on')), 'OK', 'And goes on');
create temp table seen as select (pg_temp.file('typing.md')).version as version;
insert into seen select second::bigint from pg_temp.meets('editor', pg_temp.pause('typing.md'), 'owner', pg_temp.linking((select max(version) from seen)));
select is((select max(version) from seen), (pg_temp.file('typing.md')).version, 'A link made while the version takes newer text goes to that version');
select is(pg_temp.do(null, pg_temp.type('editor', 'typing.md', 'Starttyped, and on, and later')), 'OK', 'Typing goes on');
select is(pg_temp.do('editor', pg_temp.pause('typing.md')), 'OK', 'And is saved');
select is(pg_temp.version_text((select max(version) from seen)), 'Starttyped, and on', 'The version with the link stays');
select is(pg_temp.do(null, pg_temp.type('editor', 'typing.md', 'Starttyped, once more')), 'OK', 'A link comes first now');
insert into seen select first::bigint from pg_temp.meets('owner', pg_temp.linking((pg_temp.file('typing.md')).version), 'editor', pg_temp.pause('typing.md'));
select is(pg_temp.version_text((select max(version) from seen)), 'Starttyped, and on, and later', 'It keeps the text it was made for');
select is(pg_temp.version_text((pg_temp.file('typing.md')).version), 'Starttyped, once more', 'And the typing is a version after it');

-- An agent of the editor reads, while the owner's app saves what was typed.
create function pg_temp.reads() returns text language sql as $$
  select format($q$select public.save_live_note(%L, %L) ->> 'version' from set_config('request.jwt.claims', %L, true)$q$, pg_temp.project(), pg_temp.file_id('typing.md'),
    jsonb_build_object('sub', pg_temp.person('editor'), 'role', 'authenticated', 'client_id', '96000000-0000-4000-8000-000000000001'))
$$;
select is(pg_temp.do(null, pg_temp.type('editor', 'typing.md', 'Starttyped, once more, on')), 'OK', 'Someone types');
insert into seen select second::bigint from pg_temp.meets('owner', pg_temp.pause('typing.md'), 'editor', pg_temp.reads());
select is(pg_temp.version_text((select max(version) from seen)), 'Starttyped, once more, on', 'An agent that reads during a save gets the text and number it leaves');
select is(pg_temp.do(null, pg_temp.type('editor', 'typing.md', 'Starttyped, as read')), 'OK', 'Typing goes on');
select results_eq($$select waited, second::jsonb ->> 'status' from pg_temp.meets('editor', pg_temp.reads(), null, pg_temp.type('owner', 'typing.md', 'Starttyped, as read, and since'))$$,
  $$values (true, 'applied')$$, 'Typing waits for an agent''s read');
select is((select pg_temp.version_text(version) from (select max(version) as version from seen) s), 'Starttyped, once more, on', 'What it read before stays');
select is(pg_temp.do('editor', pg_temp.pause('typing.md')), 'OK', 'The typing is saved');
select is(array(select v.content from public.file_versions v where v.file_id = pg_temp.file_id('typing.md') order by v.version desc limit 2), array['Starttyped, as read, and since', 'Starttyped, as read'], 'And so does what it read this time');

-- A note is deleted while someone opens it.
select pg_temp.request('second', 'owner', pg_temp.save(format('[{"op":"delete","path":"d.md","base_version":%s}]', (select version from public.project_files where id = pg_temp.file_id('d.md')))::jsonb));
select is(pg_temp.waits('second'), false, 'The delete is done, and not committed');
select pg_temp.request('first', 'editor', format('select public.touch_live_note_presence(%L, %L, gen_random_uuid())::text', pg_temp.project(), pg_temp.file_id('d.md')));
select ok(pg_temp.waits('first'), 'Someone who opens the note waits');
select is(pg_temp.answer('second'), 'OK', 'It is deleted');
select is(pg_temp.answer('first'), 'File unavailable', 'They learn that the file is gone, not how the database is built');

select dblink_exec('setup', format($q$
  delete from public.projects where id = %L;
  delete from auth.users where id = any (%L::uuid[]);
  delete from private.live_settings
$q$, pg_temp.project(), array[pg_temp.person('owner'), pg_temp.person('editor'), pg_temp.person('leaver1'), pg_temp.person('leaver2'), pg_temp.person('leaver3'), pg_temp.person('leaver4')]));
select dblink_disconnect(name) from unnest(array['setup', 'first', 'second', 'holder']) name;
select * from finish();
rollback;
