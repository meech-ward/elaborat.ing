-- Background work: the timers behind search (search.sql) and drawing previews
-- (drawing_previews.sql), and the log pg_cron keeps of every job. See
-- "Background work" in docs/architecture.md.
--
-- pg_cron cannot wait for work, only look for it again and again. So these
-- timers are on only while there is some: a save turns its timer on, and a
-- check once a minute turns each on or off by whether work waits for it.

-- Turns a timer on for work in the same transaction. True when it was off. A
-- save never fails or waits over this: the check finds its work within a minute.
create function private.start_timer(job_name text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  timer_id bigint;
begin
  select j.jobid into timer_id from cron.job j where j.jobname = start_timer.job_name and not j.active;
  -- Turning it on locks its row until the save commits. So a save that finds
  -- another one doing that leaves it to that one.
  if timer_id is null or not pg_try_advisory_xact_lock(hashtextextended('timer ' || start_timer.job_name, 0)) then
    return false;
  end if;
  begin
    perform cron.alter_job(timer_id, active => true);
  exception when others then
    raise warning 'Turning on % failed: %', start_timer.job_name, sqlerrm;
    return false;
  end;
  return true;
end;
$$;

revoke all on function private.start_timer(text) from public, anon, authenticated;

-- Once a minute: turns on a timer whose work waits without one (a retry whose
-- time has come, or a save that started none), and off when nothing waits. Work
-- under way counts as waiting until it is finished, because it may need another
-- try. A timer does not turn itself off, as pg_cron may then log its last run as
-- failed ("job canceled").
create function private.check_timers()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  timer record;
begin
  for timer in
    select j.jobid, j.jobname, work.waits
    from (
      values
        ('process-file-passages', exists (select from pgmq.q_file_passages)),
        ('process-drawing-previews', exists (
          select from private.drawing_preview_jobs d where d.due_at <= now() + interval '1 minute'
        ))
    ) as work (job_name, waits)
    join cron.job j on j.jobname = work.job_name
    where j.active <> work.waits
  loop
    if timer.waits then
      perform private.start_timer(timer.jobname);
    else
      perform cron.alter_job(timer.jobid, active => false);
    end if;
  end loop;
end;
$$;

revoke all on function private.check_timers() from public, anon, authenticated;

select cron.schedule('check-timers', '* * * * *', $$select private.check_timers()$$);

-- pg_cron logs every run and never deletes a line, so this keeps a week, as
-- Supabase's guide does (https://supabase.com/docs/guides/cron/quickstart).
select cron.schedule(
  'job-run-details-cleanup',
  '0 0 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$
);
