SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION public.read_live_note (
  project_id     uuid,
  file_id        uuid,
  since_sequence bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare room private.live_notes; file public.project_files; operations jsonb; full_snapshot boolean;
begin
  perform private.require_user();
  if private.project_role(read_live_note.project_id) is null then raise exception 'Project unavailable' using errcode = '42501'; end if;
  select * into file from public.project_files f where f.id = read_live_note.file_id and f.project_id = read_live_note.project_id;
  if file.id is null then raise exception 'File unavailable' using errcode = '42501'; end if;
  select * into room from private.live_notes n where n.file_id = file.id;
  if room.file_id is null then return null; end if;
  if since_sequence is not null and (since_sequence < 0 or since_sequence > room.sequence) then
    raise exception 'Invalid live sequence' using errcode = '22023';
  end if;
  full_snapshot := since_sequence is null or since_sequence < room.snapshot_sequence;
  select coalesce(jsonb_agg(jsonb_build_object(
    'sequence', u.sequence, 'mutation_id', u.mutation_id, 'update', u.update_data,
    'actor_id', u.actor_id, 'via_agent', u.via_agent, 'label', u.label, 'created_at', u.created_at
  ) order by u.sequence), '[]'::jsonb) into operations
  from private.live_note_updates u where u.file_id = room.file_id and u.session_id = room.session_id
    and u.sequence > case when full_snapshot then room.snapshot_sequence else since_sequence end
    and u.sequence <= room.sequence;
  return jsonb_build_object('file_id', file.id, 'project_id', file.project_id, 'path', file.path,
    'session_id', room.session_id, 'sequence', room.sequence, 'snapshot_sequence', room.snapshot_sequence,
    'snapshot', case when full_snapshot then room.snapshot else null end,
    'saved_version', room.saved_version, 'active', room.active, 'operations', operations);
end;
$function$;

CREATE OR REPLACE FUNCTION public.read_live_note_receipt (
  project_id   uuid,
  file_id      uuid,
  session_id   uuid,
  mutation_id  uuid,
  request_hash text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare receipt private.live_note_updates;
begin
  perform private.require_user();
  if private.project_role(read_live_note_receipt.project_id) is null or not exists (
    select 1 from private.live_notes n where n.file_id = read_live_note_receipt.file_id and n.project_id = read_live_note_receipt.project_id
  ) then raise exception 'Project unavailable' using errcode = '42501'; end if;
  select * into receipt from private.live_note_updates u where u.file_id = read_live_note_receipt.file_id
    and u.session_id = read_live_note_receipt.session_id and u.mutation_id = read_live_note_receipt.mutation_id;
  if receipt.mutation_id is null then return null; end if;
  if receipt.actor_id is distinct from auth.uid() or receipt.request_hash <> read_live_note_receipt.request_hash then
    raise exception 'This mutation id was used for a different live edit' using errcode = '22023';
  end if;
  return jsonb_build_object('sequence', receipt.sequence, 'mutation_id', receipt.mutation_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.start_live_note (
  project_id   uuid,
  file_id      uuid,
  user_id      uuid,
  session_id   uuid,
  base_version bigint,
  snapshot     text
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare file public.project_files; room private.live_notes;
begin
  perform private.live_editor(start_live_note.project_id, start_live_note.user_id);
  perform private.count_use(start_live_note.user_id, 'live_starts', 60, interval '1 minute', 'new live sessions a minute');
  select * into file from public.project_files f where f.id = start_live_note.file_id and f.project_id = start_live_note.project_id;
  if file.id is null or file.kind <> 'text' or file.path !~* '\.mdx?$' or file.path ~* '\.excalidraw\.md$' then
    raise exception 'Live editing requires a Markdown or MDX note' using errcode = '22023';
  end if;
  select * into room from private.live_notes n where n.file_id = file.id;
  if room.active then return false; end if;
  if file.version <> base_version then raise exception 'The saved note changed. Synchronize before starting live editing.' using errcode = '40001'; end if;
  insert into private.live_notes as n (file_id, project_id, session_id, snapshot, saved_version, created_by)
  values (file.id, file.project_id, start_live_note.session_id, start_live_note.snapshot, file.version, start_live_note.user_id)
  on conflict on constraint live_notes_pkey do update set session_id = excluded.session_id, snapshot = excluded.snapshot,
    saved_version = excluded.saved_version, sequence = 0, snapshot_sequence = 0, prepared_source = null,
    prepared_sequence = null, active = true, created_by = excluded.created_by, updated_at = now();
  perform realtime.send(jsonb_build_object('file_id', file.id), 'live-note', 'project:' || file.project_id::text, true);
  return true;
end;
$function$;
