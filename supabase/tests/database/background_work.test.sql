-- The timers behind search and drawing previews run only while there is work,
-- and pg_cron's log keeps a week. What the timers send is tested with search
-- and with the drawing previews.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select function_privs_are('private', 'start_timer', array['text'], 'authenticated', array[]::text[], 'People cannot turn a timer on');
select function_privs_are('private', 'check_timers', array[]::text[], 'authenticated', array[]::text[], 'People cannot run the check');
select isnt_empty($$select 1 from cron.job where jobname = 'check-timers' and schedule = '* * * * *' and active$$, 'The timers are checked once a minute');

-- Which of the two timers are on.
create function pg_temp.timers() returns text language sql as $$
  select coalesce(string_agg(jobname, ' and ' order by jobname), 'none') from cron.job
  where active and jobname in ('process-file-passages', 'process-drawing-previews')
$$;
-- Fake secrets in a transaction that is rolled back: pg_net sends nothing.
select vault.create_secret('http://project.test', 'project_url');
select vault.create_secret('a secret key', 'embed_secret_key');
create function pg_temp.requests(function_name text) returns bigint language sql as $$
  select count(*) from net.http_request_queue where url = 'http://project.test/functions/v1/' || function_name
$$;

insert into auth.users (id, email) values ('11111111-1111-4111-8111-111111111111', 'alice@example.com');
insert into public.projects (id, owner_id, title) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Recipes');
create function pg_temp.add(path text, content text) returns void language sql as $$
  insert into public.project_files (id, project_id, path, content, version)
  values (gen_random_uuid(), 'aaaaaaaa-0000-4000-8000-000000000001', add.path, add.content, 1)
$$;

delete from pgmq.q_file_passages;
select private.check_timers();
select is(pg_temp.timers(), 'none', 'Both are off while there is nothing to do');

select pg_temp.add('shopping.txt', 'Tomatoes');
select is(pg_temp.timers(), 'none', 'A file that is not searchable and has no picture turns none on');

-- Search.
select pg_temp.add('sauce.md', '# Sauce');
select is(pg_temp.timers(), 'process-file-passages', 'A saved note turns on the timer for search');
select is(pg_temp.requests('embed'), 1::bigint, 'and is sent at once');
update public.project_files set content = '# Tomato sauce', version = 2 where path = 'sauce.md';
update public.project_files set content = '# Tomato sauce, quick', version = 3 where path = 'sauce.md';
select is(pg_temp.requests('embed'), 1::bigint, 'Saves that follow are not sent one by one');
select private.process_file_passages();
select is((select count(*) from pgmq.q_file_passages where vt <= clock_timestamp()), 0::bigint, 'The timer sends them together');
select private.check_timers();
select is(pg_temp.timers(), 'process-file-passages', 'It stays on while a file is being processed, which may need another try');
delete from pgmq.q_file_passages;
select private.check_timers();
select is(pg_temp.timers(), 'none', 'and goes off when no file is left');

-- Someone typing saves one note again and again. One request does for all.
savepoint typing;
select private.start_timer('process-file-passages');
delete from pgmq.q_file_passages;
delete from net.http_request_queue;
select pg_temp.add('draft.md', '# Draft');
update public.project_files set content = content || ' more' where path = 'draft.md';
update public.project_files set content = content || ' words' where path = 'draft.md';
select pg_temp.add('other.md', '# Other');
select private.process_file_passages();
select is(
  (select string_agg(f.path, ' and ' order by f.path) from net.http_request_queue r, jsonb_array_elements(convert_from(r.body, 'UTF8')::jsonb) job
    join public.project_files f on f.id = (job ->> 'fileId')::uuid),
  'draft.md and other.md', 'Three saves of a note are sent once, and another note too');
select results_eq(
  $$select msg_id from pgmq.q_file_passages order by 1$$,
  $$select (job ->> 'jobId')::bigint from net.http_request_queue r, jsonb_array_elements(convert_from(r.body, 'UTF8')::jsonb) job order by 1$$,
  'The jobs sent are the ones left in the queue');
rollback to savepoint typing;

-- A save does not fail when its file cannot be sent.
savepoint sending_fails;
set local client_min_messages = error;
create or replace function private.process_file_passages(batch_size integer default 10, max_requests integer default 10, timeout_milliseconds integer default 300000)
returns void language plpgsql as $$ begin raise exception 'no key'; end $$;
select lives_ok($$select pg_temp.add('soup.md', '# Soup')$$, 'A note is saved even if sending it fails');
select is((select count(*) from pgmq.q_file_passages where vt <= clock_timestamp()), 1::bigint, 'and waits in the queue');
select is(pg_temp.timers(), 'process-file-passages', 'with the timer on to try again');
rollback to savepoint sending_fails;

-- Drawing previews. A drawing is searchable too, so it turns both on.
select pg_temp.add('sketch.excalidraw', '{"elements":[]}');
select is(pg_temp.timers(), 'process-drawing-previews and process-file-passages', 'A saved drawing turns both on');
select is(pg_temp.requests('drawing-previews'), 0::bigint, 'Its picture waits until the drawing has been left alone');
delete from pgmq.q_file_passages;
select private.check_timers();
select is(pg_temp.timers(), 'process-drawing-previews', 'Each goes off by itself');
update private.drawing_preview_jobs set due_at = now() + interval '1 day';
select private.check_timers();
select is(pg_temp.timers(), 'none', 'A picture put off until tomorrow does not keep its timer on');
update private.drawing_preview_jobs set due_at = now() + interval '30 seconds';
select private.check_timers();
select is(pg_temp.timers(), 'process-drawing-previews', 'One to try again within the minute turns it on');
update private.drawing_preview_jobs set due_at = null;
select private.check_timers();
select is(pg_temp.timers(), 'none', 'A finished picture leaves it off');

-- A save that leaves the timer to another save, which then fails.
select pgmq.send('file_passages', jsonb_build_object('fileId', gen_random_uuid()));
select is(pg_temp.timers(), 'none', 'A file can wait without a timer');
select private.check_timers();
select is(pg_temp.timers(), 'process-file-passages', 'until the check finds it');

-- pg_cron's log.
insert into cron.job_run_details (jobid, runid, database, username, command, status, start_time, end_time)
select 1, run, 'postgres', 'postgres', 'select 1', 'succeeded', now() - age, now() - age
from (values (900000001, interval '8 days'), (900000002, interval '6 days')) as past (run, age);
do $$ begin execute (select command from cron.job where jobname = 'job-run-details-cleanup'); end $$;
select results_eq(
  'select runid from cron.job_run_details where runid in (900000001, 900000002)',
  'values (900000002::bigint)',
  'The daily cleanup deletes what is older than a week'
);

select * from finish();
rollback;
