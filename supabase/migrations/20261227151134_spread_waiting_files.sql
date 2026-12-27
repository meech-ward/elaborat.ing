SET local check_function_bodies = off;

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
  batch jsonb;
begin
  if project_url is null or secret_key is null then
    return;
  end if;
  for batch in
    select jsonb_agg(job.message || jsonb_build_object('jobId', job.msg_id))
    from (
      select message, msg_id, ntile(max_requests) over (order by msg_id) as batch_number
      from pgmq.read('file_passages', timeout_milliseconds / 1000, max_requests * batch_size)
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
