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
$q$, array(select pg_temp.person(who) from unnest(array['owner', 'editor', 'leaver1', 'leaver2', 'leaver3']) who), pg_temp.project(), pg_temp.person('owner')));
select dblink_exec('setup', format('insert into public.project_members (project_id, user_id, role, accepted_at) values (%L, %L, ''editor'', now())', pg_temp.project(), pg_temp.person(who)))
from unnest(array['editor', 'leaver1', 'leaver2', 'leaver3']) who;
select pg_temp.request('first', 'owner', pg_temp.save('[{"op":"put","path":"a.md","content":"A\n"},{"op":"put","path":"b.md","content":"B\n"},
  {"op":"put","path":"c.md","content":"C\n"},{"op":"put","path":"d.md","content":"D\n"}]'));
select is(pg_temp.answer('first'), 'OK', 'A project with four notes');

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
create function pg_temp.leaves(who text, note text, act text, query text, what text) returns setof text language plpgsql as $$
begin
  perform pg_temp.typed(who, note);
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
$q$, pg_temp.project(), array[pg_temp.person('owner'), pg_temp.person('editor'), pg_temp.person('leaver1'), pg_temp.person('leaver2'), pg_temp.person('leaver3')]));
select dblink_disconnect(name) from unnest(array['setup', 'first', 'second', 'holder']) name;
select * from finish();
rollback;
