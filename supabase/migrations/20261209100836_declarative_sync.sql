SET local check_function_bodies = off;

CREATE TABLE "private"."live_note_updates" (
  "file_id"      uuid                     NOT NULL,
  "session_id"   uuid                     NOT NULL,
  "sequence"     bigint                   NOT NULL,
  "mutation_id"  uuid                     NOT NULL,
  "request_hash" text                     NOT NULL,
  "update_data"  text,
  "actor_id"     uuid,
  "via_agent"    boolean                  NOT NULL,
  "label"        text                     NOT NULL,
  "created_at"   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "live_note_updates_file_id_session_id_mutation_id_key" UNIQUE (file_id, session_id, mutation_id),
  CONSTRAINT "live_note_updates_label_check" CHECK ((char_length(label) <= 160)),
  CONSTRAINT "live_note_updates_pkey" PRIMARY KEY (file_id, session_id, SEQUENCE),
  CONSTRAINT "live_note_updates_request_hash_check" CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text)),
  CONSTRAINT "live_note_updates_update_data_check" CHECK ((octet_length(update_data) <= 4194304))
);

ALTER TABLE "private"."live_note_updates"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "private"."live_notes" (
  "file_id"           uuid                     NOT NULL,
  "project_id"        uuid                     NOT NULL,
  "session_id"        uuid                     NOT NULL,
  "active"            boolean                  NOT NULL DEFAULT true,
  "sequence"          bigint                   NOT NULL DEFAULT 0,
  "snapshot_sequence" bigint                   NOT NULL DEFAULT 0,
  "snapshot"          text                     NOT NULL,
  "saved_version"     bigint                   NOT NULL,
  "prepared_sequence" bigint,
  "prepared_source"   text,
  "created_by"        uuid,
  "updated_at"        timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "live_notes_check" CHECK (((snapshot_sequence >= 0) AND (snapshot_sequence <= sequence))),
  CONSTRAINT "live_notes_pkey" PRIMARY KEY (file_id),
  CONSTRAINT "live_notes_prepared_source_check" CHECK ((octet_length(prepared_source) <= 2097152)),
  CONSTRAINT "live_notes_sequence_check" CHECK (((sequence >= 0) AND (sequence <= '9007199254740991'::bigint))),
  CONSTRAINT "live_notes_session_id_key" UNIQUE (session_id),
  CONSTRAINT "live_notes_snapshot_check" CHECK (((octet_length(snapshot) >= 1) AND (octet_length(snapshot) <= 11184812)))
);

ALTER TABLE "private"."live_notes"
  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.live_editor (
  project_id uuid,
  user_id    uuid
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare p public.projects;
begin
  select * into p from public.projects where id = live_editor.project_id for update;
  if live_editor.user_id is null or p.id is null or not (
    p.owner_id = live_editor.user_id or exists (
      select 1 from public.project_members m where m.project_id = p.id
      and m.user_id = live_editor.user_id and m.accepted_at is not null and m.role = 'editor'
    )) then raise exception 'Editor access is required' using errcode = '42501'; end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_files (
  project_id  uuid,
  mutation_id uuid,
  changes     jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  -- The agent saving, from its token; null in the app.
  agent_client text := nullif((select auth.jwt()) ->> 'client_id', '');
  p public.projects;
  existing_receipt private.save_receipts;
  change_hash bytea;
  change jsonb;
  op text;
  change_path text;
  target_path text;
  base_version bigint;
  current_file public.project_files;
  saved_file public.project_files;
  old_bytes bigint;
  image public.image_assets;
  image_snapshot jsonb;
  byte_delta bigint := 0;
  touched text[] := '{}';
  added_file_paths text[] := '{}';
  added_paths text[] := '{}';
  collision text;
  conflict_list jsonb[] := '{}';
  applied jsonb[] := '{}';
  new_revision bigint;
  result jsonb;
begin
  perform private.check_limit('saves_per_minute');
  if save_files.project_id is null or save_files.mutation_id is null then
    raise exception 'Project id and mutation id are required' using errcode = '22023';
  end if;
  if jsonb_typeof(save_files.changes) is distinct from 'array'
    or jsonb_array_length(save_files.changes) not between 1 and 4096 then
    raise exception 'Changes must be a list of 1 to 4096 items' using errcode = '22023';
  end if;

  -- Archived projects still answer retries of saves that already happened.
  p := private.lock_project_for_edit(save_files.project_id, true);

  change_hash := sha256(convert_to(save_files.changes::text, 'UTF8'));
  select * into existing_receipt
  from private.save_receipts r
  where r.project_id = p.id and r.mutation_id = save_files.mutation_id;
  if existing_receipt.mutation_id is not null then
    if existing_receipt.user_id <> uid or existing_receipt.payload_hash <> change_hash then
      raise exception 'This mutation id was already used for a different save' using errcode = '22023';
    end if;
    return existing_receipt.result;
  end if;

  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;

  new_revision := p.revision + 1;

  -- Validate every change and check versions before writing anything.
  for change in select value from jsonb_array_elements(save_files.changes) loop
    if jsonb_typeof(change) is distinct from 'object' then
      raise exception 'Each change must be an object' using errcode = '22023';
    end if;
    op := change ->> 'op';
    change_path := change ->> 'path';
    base_version := null;
    if op is null or op not in ('put', 'asset', 'delete', 'move', 'mkdir', 'rmdir') then
      raise exception 'Unknown change op: %', left(coalesce(op, '(missing)'), 50) using errcode = '22023';
    end if;
    if not private.is_valid_path(change_path) then
      raise exception 'Invalid path: %', left(coalesce(change_path, '(missing)'), 200) using errcode = '22023';
    end if;
    if change_path = any (touched) then
      raise exception 'A save can change each path only once: %', change_path using errcode = '22023';
    end if;
    touched := touched || change_path;

    if op in ('put', 'asset', 'delete', 'move') and coalesce(jsonb_typeof(change -> 'base_version'), 'null') <> 'null' then
      if jsonb_typeof(change -> 'base_version') <> 'number'
        or (change ->> 'base_version') !~ '^[1-9][0-9]{0,17}$' then
        raise exception 'base_version must be a positive whole number' using errcode = '22023';
      end if;
      base_version := (change ->> 'base_version')::bigint;
    end if;
    if op in ('delete', 'move') and base_version is null then
      raise exception '% needs base_version: %', op, change_path using errcode = '22023';
    end if;
    if op = 'put' and jsonb_typeof(change -> 'content') is distinct from 'string' then
      raise exception 'put needs string content: %', change_path using errcode = '22023';
    end if;
    if op = 'move' and change ? 'content' and jsonb_typeof(change -> 'content') <> 'string' then
      raise exception 'move content must be a string: %', change_path using errcode = '22023';
    end if;

    if op in ('put', 'asset', 'delete', 'move') then
      select * into current_file
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      if current_file.id is not null and exists (select 1 from private.live_notes n where n.file_id = current_file.id and n.active)
        and current_setting('app.live_checkpoint', true) is distinct from current_file.id::text then
        raise exception 'This note is live. Use live passage edits, or finish live editing before replacing, moving or deleting it.' using errcode = '55000';
      end if;
      if (base_version is null and current_file.id is not null)
        or (base_version is not null and current_file.version is distinct from base_version) then
        conflict_list := conflict_list || jsonb_build_object(
          'path', change_path,
          'base_version', base_version,
          'current', case when current_file.id is null then null else jsonb_build_object(
            'id', current_file.id, 'version', current_file.version, 'content', current_file.content, 'kind', current_file.kind, 'asset_id', current_file.asset_id, 'asset', current_file.asset) end
        );
      end if;
    end if;

    if (op = 'put' or (op = 'move' and change ? 'content')) and current_file.kind = 'image' then
      raise exception 'Image files need an explicit image operation: %', change_path using errcode = '22023';
    end if;
    if op = 'asset' or (op = 'move' and change ? 'asset_id') then
      if op = 'move' and change ? 'content' then
        raise exception 'A move can carry text or an image reference, not both' using errcode = '22023';
      end if;
      if jsonb_typeof(change -> 'asset_id') is distinct from 'string' or (change ->> 'asset_id') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' then
        raise exception 'asset needs an image id' using errcode = '22023';
      end if;
      select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid for update;
      if image.project_id = p.id and image.created_by = uid and image.state <> 'committed' and image.expires_at <= now() then
        raise exception 'This image upload expired. Try again with a new image id.' using errcode = 'PT410';
      end if;
      if image.id is null or image.project_id <> p.id
        or (image.state <> 'committed' and (image.state <> 'ready' or image.created_by is distinct from uid or image.expires_at <= now())) then
        raise exception 'Image is not ready in this project' using errcode = '42501';
      end if;
    end if;

    if op = 'move' then
      target_path := change ->> 'to';
      if not private.is_valid_path(target_path) then
        raise exception 'Invalid path: %', left(coalesce(target_path, '(missing)'), 200) using errcode = '22023';
      end if;
      if target_path = any (touched) then
        raise exception 'A save can change each path only once: %', target_path using errcode = '22023';
      end if;
      touched := touched || target_path;
      select * into current_file
      from public.project_files f
      where f.project_id = p.id and f.path = target_path;
      if current_file.id is not null then
        conflict_list := conflict_list || jsonb_build_object(
          'path', target_path,
          'base_version', null,
          'current', jsonb_build_object(
            'id', current_file.id, 'version', current_file.version, 'content', current_file.content, 'kind', current_file.kind, 'asset_id', current_file.asset_id, 'asset', current_file.asset)
        );
      end if;
    end if;
  end loop;

  if cardinality(conflict_list) > 0 then
    return jsonb_build_object(
      'status', 'conflict',
      'project', jsonb_build_object('id', p.id, 'revision', p.revision),
      'conflicts', to_jsonb(conflict_list)
    );
  end if;

  -- Apply. Every changed file takes the new revision as its version.
  for change in select value from jsonb_array_elements(save_files.changes) loop
    op := change ->> 'op';
    change_path := change ->> 'path';

    if op in ('put', 'asset') then
      image_snapshot := null;
      if op = 'asset' then
        select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid;
        image_snapshot := jsonb_build_object('id', image.id, 'media_type', image.media_type,
          'byte_length', image.byte_length, 'width', image.width, 'height', image.height, 'sha256', image.sha256,
          'object_key', image.object_key, 'preview_key', image.preview_key, 'preview_type', image.preview_type, 'preview_byte_length', image.preview_byte_length);
        update public.image_assets a set state = 'committed', committed_at = coalesce(a.committed_at, now()) where a.id = image.id;
      end if;
      select case when f.kind = 'image' then (f.asset ->> 'byte_length')::bigint else octet_length(f.content) end into old_bytes
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      insert into public.project_files as f (project_id, path, content, kind, asset_id, asset, version, updated_by)
      values (p.id, change_path, case when op = 'asset' then '' else change ->> 'content' end,
        case when op = 'asset' then 'image' else 'text' end, case when op = 'asset' then image.id else null end, image_snapshot, new_revision, uid)
      on conflict on constraint project_files_project_path_key do update
        set content = excluded.content,
            kind = excluded.kind, asset_id = excluded.asset_id, asset = excluded.asset,
            version = excluded.version,
            updated_by = excluded.updated_by,
            updated_at = now()
      returning * into saved_file;
      byte_delta := byte_delta + case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end - coalesce(old_bytes, 0);
      if old_bytes is null then
        added_file_paths := added_file_paths || change_path;
        added_paths := added_paths || change_path;
      end if;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, saved_file.content, saved_file.kind, saved_file.asset_id, saved_file.asset, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'delete' then
      delete from public.project_files f
      where f.project_id = p.id and f.path = change_path
      returning * into saved_file;
      byte_delta := byte_delta - case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, deleted, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, null, saved_file.kind, saved_file.asset_id, saved_file.asset, true, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'move' then
      image_snapshot := null;
      if change ? 'asset_id' then
        select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid;
        image_snapshot := jsonb_build_object('id', image.id, 'media_type', image.media_type,
          'byte_length', image.byte_length, 'width', image.width, 'height', image.height, 'sha256', image.sha256,
          'object_key', image.object_key, 'preview_key', image.preview_key, 'preview_type', image.preview_type, 'preview_byte_length', image.preview_byte_length);
        update public.image_assets a set state = 'committed', committed_at = coalesce(a.committed_at, now()) where a.id = image.id;
      end if;
      target_path := change ->> 'to';
      select case when f.kind = 'image' then (f.asset ->> 'byte_length')::bigint else octet_length(f.content) end into old_bytes
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      -- A move may also carry new content, so moving a file and rewriting
      -- its own content (for example a self-reference) is one change.
      update public.project_files f
      set path = target_path,
          content = case when image_snapshot is not null then '' else coalesce(change ->> 'content', f.content) end,
          kind = case when image_snapshot is not null then 'image' else f.kind end,
          asset_id = case when image_snapshot is not null then image.id else f.asset_id end,
          asset = coalesce(image_snapshot, f.asset),
          version = new_revision,
          updated_by = uid,
          updated_at = now()
      where f.project_id = p.id and f.path = change_path
      returning * into saved_file;
      byte_delta := byte_delta + case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end - old_bytes;
      added_file_paths := added_file_paths || target_path;
      added_paths := added_paths || target_path;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, saved_file.content, saved_file.kind, saved_file.asset_id, saved_file.asset, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'to', target_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'mkdir' then
      insert into public.project_folders (project_id, path)
      values (p.id, change_path)
      on conflict on constraint project_folders_pkey do nothing;
      added_paths := added_paths || change_path;
      applied := applied || jsonb_build_object('op', op, 'path', change_path);

    elsif op = 'rmdir' then
      -- Removes only the folder entry; files keep their paths.
      delete from public.project_folders d
      where d.project_id = p.id and d.path = change_path;
      applied := applied || jsonb_build_object('op', op, 'path', change_path);
    end if;
  end loop;

  -- A path is either a file or a folder, and a file cannot contain anything.
  select a.path into collision
  from unnest(added_paths) as a(path)
  where exists (
      -- a file sits where one of this path's folders should be
      select 1 from public.project_files f
      where f.project_id = p.id and f.path = any (private.path_ancestors(a.path))
    )
    or (
      -- a file and a folder share this path
      exists (select 1 from public.project_files f where f.project_id = p.id and f.path = a.path)
      and exists (select 1 from public.project_folders d where d.project_id = p.id and d.path = a.path)
    )
  limit 1;
  if collision is null then
    -- a new file already has files or folders below it
    select a.path into collision
    from unnest(added_file_paths) as a(path)
    where exists (
        select 1 from public.project_files f
        where f.project_id = p.id
          and f.path >= (a.path || '/') collate "C"
          and f.path < (a.path || '0') collate "C"
      )
      or exists (
        select 1 from public.project_folders d
        where d.project_id = p.id
          and d.path >= (a.path || '/') collate "C"
          and d.path < (a.path || '0') collate "C"
      )
    limit 1;
  end if;
  if collision is not null then
    raise exception 'Path is already used by a file or folder: %', collision
      using errcode = '23505', detail = collision;
  end if;

  if (select count(*) from public.project_files f where f.project_id = p.id) > 4096
    or (select count(*) from public.project_folders d where d.project_id = p.id) > 4096 then
    raise exception 'A project can hold at most 4096 files and 4096 folders' using errcode = '54000';
  end if;
  if p.content_bytes + byte_delta > 67108864 then
    raise exception 'A project can hold at most 64 MiB of files' using errcode = '54000';
  end if;

  update public.projects
  set revision = new_revision,
      content_bytes = content_bytes + byte_delta,
      updated_at = now()
  where id = p.id;

  result := jsonb_build_object(
    'status', 'saved',
    'project', jsonb_build_object('id', p.id, 'revision', new_revision),
    'changes', to_jsonb(applied)
  );

  insert into private.save_receipts (project_id, mutation_id, user_id, payload_hash, result)
  values (p.id, save_files.mutation_id, uid, change_hash, result);

  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.append_live_note (
  project_id        uuid,
  file_id           uuid,
  session_id        uuid,
  user_id           uuid,
  via_agent         boolean,
  expected_sequence bigint,
  mutation_id       uuid,
  request_hash      text,
  update_data       text,
  label             text,
  snapshot          text    DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare room private.live_notes; receipt private.live_note_updates; next_sequence bigint;
begin
  perform private.live_editor(append_live_note.project_id, append_live_note.user_id);
  select * into room from private.live_notes n where n.file_id = append_live_note.file_id and n.project_id = append_live_note.project_id for update;
  if room.file_id is null or not room.active or room.session_id <> append_live_note.session_id then
    raise exception 'This live session has ended. Keep your recovery copy.' using errcode = '55000';
  end if;
  select * into receipt from private.live_note_updates u where u.file_id = room.file_id and u.session_id = room.session_id and u.mutation_id = append_live_note.mutation_id;
  if receipt.mutation_id is not null then
    if receipt.actor_id is distinct from user_id or receipt.request_hash <> append_live_note.request_hash then
      raise exception 'This mutation id was used for a different live edit' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'applied', 'sequence', receipt.sequence, 'mutation_id', receipt.mutation_id);
  end if;
  if room.sequence <> expected_sequence then return jsonb_build_object('status', 'retry'); end if;
  perform private.count_use(append_live_note.user_id, 'live_updates', 1800, interval '1 minute', 'live updates a minute');
  if update_data is null or octet_length(update_data) = 0 or label is null then raise exception 'A validated update is required' using errcode = '22023'; end if;
  next_sequence := room.sequence + 1;
  insert into private.live_note_updates(file_id, session_id, sequence, mutation_id, request_hash, update_data, actor_id, via_agent, label)
  values (room.file_id, room.session_id, next_sequence, append_live_note.mutation_id, append_live_note.request_hash,
    append_live_note.update_data, user_id, append_live_note.via_agent, append_live_note.label);
  update private.live_notes n set sequence = next_sequence, updated_at = now(), prepared_source = null, prepared_sequence = null,
    snapshot = coalesce(append_live_note.snapshot, n.snapshot),
    snapshot_sequence = case when append_live_note.snapshot is null then n.snapshot_sequence else next_sequence end
    where n.file_id = room.file_id;
  if append_live_note.snapshot is not null then
    -- Retain identity receipts and attribution; the compacted state contains the updates.
    update private.live_note_updates u set update_data = null where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence <= next_sequence;
  end if;
  perform realtime.send(jsonb_build_object('sequence', next_sequence, 'session_id', room.session_id), 'changed', 'live:' || room.file_id::text, true);
  return jsonb_build_object('status', 'applied', 'sequence', next_sequence, 'mutation_id', append_live_note.mutation_id);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, boolean, bigint, uuid, text, text, text, text) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.checkpoint_live_note (
  project_id uuid,
  file_id    uuid,
  session_id uuid,
  sequence   bigint,
  finish     boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare room private.live_notes; file public.project_files; saved jsonb; result_version bigint;
begin
  perform private.lock_project_for_edit(checkpoint_live_note.project_id);
  select * into room from private.live_notes n where n.file_id = checkpoint_live_note.file_id and n.project_id = checkpoint_live_note.project_id for update;
  if room.file_id is null or room.session_id <> checkpoint_live_note.session_id then raise exception 'Live session unavailable' using errcode = '55000'; end if;
  if not room.active then return jsonb_build_object('status', 'saved', 'version', room.saved_version, 'active', false); end if;
  if room.sequence <> checkpoint_live_note.sequence or room.prepared_sequence is distinct from room.sequence or room.prepared_source is null then
    return jsonb_build_object('status', 'retry');
  end if;
  select * into file from public.project_files f where f.id = room.file_id;
  if file.version <> room.saved_version then raise exception 'The saved file changed outside this live session' using errcode = '40001'; end if;
  result_version := file.version;
  if file.content <> room.prepared_source then
    perform set_config('app.live_checkpoint', room.file_id::text, true);
    saved := private.save_files(room.project_id, gen_random_uuid(), jsonb_build_array(jsonb_build_object(
      'op', 'put', 'path', file.path, 'base_version', file.version, 'content', room.prepared_source)));
    perform set_config('app.live_checkpoint', '', true);
    if saved ->> 'status' <> 'saved' then raise exception 'The saved file changed outside this live session' using errcode = '40001'; end if;
    result_version := (saved #>> '{project,revision}')::bigint;
  end if;
  update private.live_notes n set saved_version = result_version, active = not finish where n.file_id = room.file_id;
  if finish then
    perform realtime.send(jsonb_build_object('sequence', room.sequence, 'session_id', room.session_id), 'changed', 'live:' || room.file_id::text, true);
  end if;
  return jsonb_build_object('status', 'saved', 'version', result_version, 'active', not finish);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."checkpoint_live_note"(uuid, uuid, uuid, bigint, boolean) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.prepare_live_note_checkpoint (
  project_id uuid,
  file_id    uuid,
  session_id uuid,
  user_id    uuid,
  sequence   bigint,
  source     text
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.live_editor(prepare_live_note_checkpoint.project_id, prepare_live_note_checkpoint.user_id);
  update private.live_notes n set prepared_sequence = prepare_live_note_checkpoint.sequence, prepared_source = source
    where n.file_id = prepare_live_note_checkpoint.file_id and n.project_id = prepare_live_note_checkpoint.project_id
      and n.session_id = prepare_live_note_checkpoint.session_id and n.active and n.sequence = prepare_live_note_checkpoint.sequence;
  return found;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."prepare_live_note_checkpoint"(uuid, uuid, uuid, uuid, bigint, text) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.read_live_note (
  project_id     uuid,
  file_id        uuid,
  since_sequence bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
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

REVOKE ALL ON FUNCTION "public"."read_live_note"(uuid, uuid, bigint) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.read_live_note_receipt (
  project_id   uuid,
  file_id      uuid,
  session_id   uuid,
  mutation_id  uuid,
  request_hash text
)
  RETURNS jsonb
  LANGUAGE plpgsql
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

REVOKE ALL ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, uuid, text) FROM PUBLIC, "anon", "service_role";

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
  on conflict (file_id) do update set session_id = excluded.session_id, snapshot = excluded.snapshot,
    saved_version = excluded.saved_version, sequence = 0, snapshot_sequence = 0, prepared_source = null,
    prepared_sequence = null, active = true, created_by = excluded.created_by, updated_at = now();
  perform realtime.send(jsonb_build_object('file_id', file.id), 'live-note', 'project:' || file.project_id::text, true);
  return true;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, bigint, text) FROM PUBLIC, "anon", "authenticated";

ALTER TABLE "private"."live_note_updates"
  ADD CONSTRAINT "live_note_updates_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_created_by_fkey" FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_file_id_fkey" FOREIGN KEY (file_id) REFERENCES public.project_files(id) ON DELETE CASCADE;

ALTER TABLE "private"."live_note_updates"
  ADD CONSTRAINT "live_note_updates_file_id_fkey" FOREIGN KEY (file_id) REFERENCES private.live_notes(file_id) ON DELETE CASCADE;

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_project_id_fkey" FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

CREATE INDEX live_note_updates_actor_idx ON private.live_note_updates USING btree (actor_id);

CREATE INDEX live_notes_created_by_idx ON private.live_notes USING btree (created_by);

CREATE INDEX live_notes_project_idx ON private.live_notes USING btree (project_id);

CREATE POLICY "Service reads live update receipts" ON "private"."live_note_updates"
  FOR SELECT
  TO "service_role"
  USING (true);

CREATE POLICY "Service reads validated live notes" ON "private"."live_notes"
  FOR SELECT
  TO "service_role"
  USING (true);

CREATE POLICY "People can receive live signals for readable notes" ON "realtime"."messages"
  FOR SELECT
  TO "authenticated"
  USING (((EXTENSION = 'broadcast'::text) AND (( SELECT realtime.topic() AS topic) IN ( SELECT ('live:'::text || (f.id)::text)
   FROM public.project_files f
  WHERE (f.project_id IN ( SELECT private.readable_project_ids() AS readable_project_ids))))));

REVOKE ALL ON FUNCTION "private"."live_editor"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."live_editor"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, boolean, bigint, uuid, text, text, text, text) TO "postgres", "service_role";

GRANT EXECUTE ON FUNCTION "public"."checkpoint_live_note"(uuid, uuid, uuid, bigint, boolean) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."prepare_live_note_checkpoint"(uuid, uuid, uuid, uuid, bigint, text) TO "postgres", "service_role";

GRANT EXECUTE ON FUNCTION "public"."read_live_note"(uuid, uuid, bigint) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, uuid, text) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, bigint, text) TO "postgres", "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "private"."live_note_updates" TO "postgres";

GRANT SELECT ON TABLE "private"."live_note_updates" TO "service_role";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "private"."live_notes" TO "postgres";

GRANT SELECT ON TABLE "private"."live_notes" TO "service_role";
