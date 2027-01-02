SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.check_timers()
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.claim_drawing_preview_job()
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare settings record; candidate record; picked private.drawing_preview_jobs;
  stamp timestamptz := clock_timestamp(); today date; result jsonb; token uuid;
begin
  perform private.require_drawing_preview_worker();
  -- Exact global active/daily limits require serialization across workers.
  perform pg_advisory_xact_lock(728431, 1);
  stamp := clock_timestamp(); today := (stamp at time zone 'UTC')::date;
  select * into settings from private.drawing_preview_limits();
  delete from private.drawing_preview_global_usage where day in
    (select day from private.drawing_preview_global_usage where day < today - 2 order by day limit 500);
  delete from private.drawing_preview_project_usage where (project_id, day) in
    (select project_id, day from private.drawing_preview_project_usage where day < today - 2 order by day, project_id limit 500);

  -- Abandoned work consumes an attempt. Superseded leases release their slot
  -- without changing the new generation's pending state or retry count.
  for candidate in select * from private.drawing_preview_jobs
    where lease_token is not null and lease_expires_at <= stamp for update skip locked
  loop
    if candidate.claimed_generation = candidate.desired_generation then
      update public.drawing_previews set status = 'error', png = null, metadata = null,
        error_code = 'lease_expired', message = 'The preview worker stopped before publishing.', updated_at = stamp
        where file_id = candidate.file_id and generation = candidate.desired_generation;
      update private.drawing_preview_jobs set due_at = case when attempts < settings.max_attempts
        then stamp + make_interval(secs => least(600, 30 * (2 ^ greatest(0, attempts - 1))::integer)) else null end
        where file_id = candidate.file_id;
    end if;
    update private.drawing_preview_jobs set lease_token = null, claimed_generation = null,
      lease_expires_at = null, updated_at = stamp where file_id = candidate.file_id;
  end loop;
  delete from private.drawing_preview_leases where lease_token in
    (select lease_token from private.drawing_preview_leases where expires_at <= stamp order by expires_at limit 500);
  perform private.defer_drawing_preview_quotas(stamp);
  if (select count(*) from private.drawing_preview_leases where expires_at > stamp) >= settings.active_jobs
    or coalesce((select attempts from private.drawing_preview_global_usage where day = today), 0) >= settings.global_daily then return null; end if;

  select j.* into picked from private.drawing_preview_jobs j
    join public.project_files f on f.id = j.file_id
    left join private.drawing_preview_project_usage u on u.project_id = j.project_id and u.day = today
    where j.lease_token is null and j.due_at <= stamp and j.attempts < settings.max_attempts
      and (j.last_started_at is null or j.last_started_at <= stamp - make_interval(secs => settings.start_gap_seconds))
      and coalesce(u.attempts, 0) < settings.project_daily
      and f.kind = 'text' and private.is_drawing_preview_path(f.path)
    order by j.due_at, j.file_id for update of j skip locked limit 1;
  if not found then return null; end if;
  token := gen_random_uuid();
  update private.drawing_preview_jobs set attempts = attempts + 1,
    last_started_at = stamp, lease_token = token, claimed_generation = desired_generation,
    lease_expires_at = stamp + make_interval(secs => settings.lease_seconds), updated_at = stamp
    where file_id = picked.file_id;
  update public.drawing_previews set status = 'pending', png = null, metadata = null,
    error_code = null, message = null, updated_at = stamp
    where file_id = picked.file_id and generation = picked.desired_generation;
  insert into private.drawing_preview_leases(lease_token, file_id, project_id, generation, expires_at)
    values (token, picked.file_id, picked.project_id, picked.desired_generation,
      stamp + make_interval(secs => settings.lease_seconds));
  insert into private.drawing_preview_global_usage(day, attempts) values (today, 1)
    on conflict (day) do update set attempts = private.drawing_preview_global_usage.attempts + 1;
  insert into private.drawing_preview_project_usage(project_id, day, attempts) values (picked.project_id, today, 1)
    on conflict (project_id, day) do update set attempts = private.drawing_preview_project_usage.attempts + 1;

  -- All source/canvas/layout rows (including absence) share this statement's
  -- MVCC snapshot. A subsequent change invalidates the generation/lease.
  select jsonb_build_object('file_id', f.id, 'project_id', f.project_id,
    'path', f.path, 'file_version', f.version, 'generation', picked.desired_generation,
    'lease_token', token, 'lease_expires_at', stamp + make_interval(secs => settings.lease_seconds),
    'attempt', picked.attempts + 1,
    'inputs', (select jsonb_agg(jsonb_build_object('path', p.path, 'id', i.id,
      'kind', i.kind, 'version', i.version, 'content', i.content) order by p.ordinal)
      from unnest(case when f.path ~* '\.d2$' then
        array[f.path, regexp_replace(f.path, '\.d2$', '.excalidraw', 'i'), f.path || '.json']
        else array[f.path] end) with ordinality p(path, ordinal)
      left join public.project_files i on i.project_id = f.project_id and i.path = p.path))
    into result from public.project_files f where f.id = picked.file_id;
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.process_file_passages (
  batch_size           integer DEFAULT 10,
  max_requests         integer DEFAULT 10,
  timeout_milliseconds integer DEFAULT 300000
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  project_url text := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url');
  secret_key text := (select decrypted_secret from vault.decrypted_secrets where name = 'embed_secret_key');
  waiting pgmq.message_record[];
  latest bigint[];
  batch jsonb;
begin
  if project_url is null or secret_key is null then
    return;
  end if;
  waiting := array(select job from pgmq.read('file_passages', timeout_milliseconds / 1000, max_requests * batch_size) as job);
  -- A job is for the file as it is now. So of several for one file, as someone
  -- typing leaves, the last one is enough.
  latest := array(select max(job.msg_id) from unnest(waiting) as job group by job.message ->> 'fileId');
  perform pgmq.delete('file_passages', job.msg_id) from unnest(waiting) as job where job.msg_id <> all (latest);
  for batch in
    select jsonb_agg(job.message || jsonb_build_object('jobId', job.msg_id))
    from (
      select message, msg_id, ntile(max_requests) over (order by msg_id) as batch_number
      from unnest(waiting)
      where msg_id = any (latest)
    ) as job
    group by job.batch_number
  loop
    perform net.http_post(
      url => project_url || '/functions/v1/embed',
      headers => jsonb_build_object('Content-Type', 'application/json', 'apikey', secret_key),
      body => batch,
      timeout_milliseconds => timeout_milliseconds
    );
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION private.queue_drawing_preview (
  target_file uuid
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare f public.project_files; next_generation bigint; settings record;
begin
  select * into f from public.project_files where id = target_file;
  if not found then return; end if;
  if f.kind <> 'text' or not private.is_drawing_preview_path(f.path) then
    delete from public.drawing_previews where file_id = target_file;
    -- Keep prior start time and cancellation reservation across a same-ID
    -- unsupported rename. Returning to a drawing must still honor its gap.
    -- Ordinary files that were never drawings do not acquire a job row.
    update private.drawing_preview_jobs set project_id = f.project_id,
      desired_generation = desired_generation + 1, attempts = 0, due_at = null,
      updated_at = clock_timestamp() where file_id = target_file;
    return;
  end if;
  select * into settings from private.drawing_preview_limits();
  insert into private.drawing_preview_jobs(file_id, project_id, due_at)
    values (f.id, f.project_id, clock_timestamp() + make_interval(secs => settings.quiet_seconds))
    on conflict (file_id) do update set
      project_id = excluded.project_id,
      desired_generation = private.drawing_preview_jobs.desired_generation + 1,
      attempts = 0,
      due_at = greatest(clock_timestamp() + make_interval(secs => settings.quiet_seconds),
        private.drawing_preview_jobs.last_started_at + make_interval(secs => settings.start_gap_seconds)),
      updated_at = clock_timestamp()
    returning desired_generation into next_generation;
  insert into public.drawing_previews(file_id, project_id, file_version, generation)
    values (f.id, f.project_id, f.version, next_generation)
    on conflict (file_id) do update set
      project_id = excluded.project_id, file_version = excluded.file_version,
      generation = excluded.generation, status = 'pending', png = null, metadata = null,
      error_code = null, message = null, updated_at = clock_timestamp();
  perform private.start_timer('process-drawing-previews');
exception when foreign_key_violation then
  -- A root deleted concurrently with backfill needs no artifact or job.
  return;
end;
$function$;

CREATE OR REPLACE FUNCTION private.queue_file_passages()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  if (new.kind = 'text' and private.is_searchable_path(new.path))
    or (tg_op = 'UPDATE' and old.kind = 'text' and private.is_searchable_path(old.path)) then
    perform pgmq.send('file_passages', jsonb_build_object('fileId', new.id));
    -- The first save in a while is sent at once. The timer sends those that
    -- follow together, so someone typing does not cause a request per save.
    if private.start_timer('process-file-passages') then
      begin
        perform private.process_file_passages();
      exception when others then
        -- The save goes on, and the timer tries again.
        raise warning 'Sending saved files to the embed function failed: %', sqlerrm;
      end;
    end if;
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.queue_missing_drawing_previews()
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare candidate record;
begin
  for candidate in
    select f.id from public.project_files f
    where f.kind = 'text' and private.is_drawing_preview_path(f.path)
      and (not exists (select 1 from public.drawing_previews p where p.file_id = f.id)
        or not exists (select 1 from private.drawing_preview_jobs j where j.file_id = f.id))
    order by f.id limit 25
  loop perform private.queue_drawing_preview(candidate.id); end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION private.start_timer (
  job_name text
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.wake_drawing_previews()
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare project_url text := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url');
  secret_key text := (select decrypted_secret from vault.decrypted_secrets where name = 'embed_secret_key');
  settings record; stamp timestamptz := clock_timestamp(); today date;
begin
  if exists (select 1 from private.drawing_preview_dispatch where not_before > stamp) then return; end if;
  if project_url is null or secret_key is null then return; end if;
  select * into settings from private.drawing_preview_limits();
  today := (stamp at time zone 'UTC')::date;
  perform private.defer_drawing_preview_quotas(stamp);
  delete from private.drawing_preview_leases where lease_token in
    (select lease_token from private.drawing_preview_leases where expires_at <= stamp order by expires_at limit 500);
  if coalesce((select attempts from private.drawing_preview_global_usage where day = today), 0) >= settings.global_daily
    or (select count(*) from private.drawing_preview_leases where expires_at > stamp) >= settings.active_jobs then return; end if;
  if not exists (select 1 from private.drawing_preview_jobs j
    left join private.drawing_preview_project_usage u on u.project_id = j.project_id and u.day = today
    where j.due_at <= stamp and (j.lease_token is null or j.lease_expires_at <= stamp)
      and coalesce(u.attempts, 0) < settings.project_daily) then return; end if;
  perform net.http_post(url => project_url || '/functions/v1/drawing-previews',
    headers => jsonb_build_object('Content-Type', 'application/json', 'apikey', secret_key),
    body => '{}'::jsonb, timeout_milliseconds => 55000);
end;
$function$;

REVOKE ALL ON FUNCTION "private"."check_timers"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."queue_missing_drawing_previews"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."start_timer"(text) FROM PUBLIC;

SELECT cron.schedule_in_database('check-timers', '* * * * *', 'select private.check_timers()', 'postgres', NULL, true);

SELECT cron.schedule_in_database('job-run-details-cleanup', '0 0 * * *', 'delete from cron.job_run_details where end_time < now() - interval ''7 days''', 'postgres', NULL, true);

SELECT cron.schedule_in_database('queue-missing-drawing-previews', '40 * * * *', 'select private.queue_missing_drawing_previews()', 'postgres', NULL, true);
