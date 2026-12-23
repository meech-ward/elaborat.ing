-- Validated Yjs source updates. Only the authenticated Edge service writes
-- binary state; user-scoped functions read rooms and commit prepared snapshots.
create table private.live_notes (
  file_id uuid primary key references public.project_files(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  session_id uuid not null unique,
  active boolean not null default true,
  sequence bigint not null default 0 check (sequence between 0 and 9007199254740991),
  snapshot_sequence bigint not null default 0 check (snapshot_sequence >= 0 and snapshot_sequence <= sequence),
  snapshot text not null check (octet_length(snapshot) between 1 and 11184812),
  saved_version bigint not null,
  prepared_sequence bigint,
  prepared_source text check (octet_length(prepared_source) <= 2097152),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index live_notes_project_idx on private.live_notes(project_id);
create index live_notes_created_by_idx on private.live_notes(created_by);
alter table private.live_notes enable row level security;
revoke all on private.live_notes from public, anon, authenticated;
grant select on private.live_notes to service_role;
create policy "Service reads validated live notes" on private.live_notes for select to service_role using (true);

create table private.live_note_updates (
  file_id uuid not null references private.live_notes(file_id) on delete cascade,
  session_id uuid not null,
  sequence bigint not null,
  mutation_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  update_data text check (octet_length(update_data) <= 4194304),
  actor_id uuid references auth.users(id) on delete set null,
  via_agent boolean not null,
  label text not null check (char_length(label) <= 160),
  created_at timestamptz not null default now(),
  primary key (file_id, session_id, sequence),
  unique (file_id, session_id, mutation_id)
);
create index live_note_updates_actor_idx on private.live_note_updates(actor_id);
alter table private.live_note_updates enable row level security;
revoke all on private.live_note_updates from public, anon, authenticated;
grant select on private.live_note_updates to service_role;
create policy "Service reads live update receipts" on private.live_note_updates for select to service_role using (true);

-- The service passes identity only from a verified access token. Check current
-- membership again inside the transaction, including revoked invitations.
create function private.live_editor(project_id uuid, user_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function private.live_editor(uuid, uuid) from public, anon, authenticated;

create function public.read_live_note(project_id uuid, file_id uuid, since_sequence bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
    'actor_id', u.actor_id, 'actor_name', coalesce((select private.person_name(a.raw_user_meta_data, 'Member') from auth.users a where a.id = u.actor_id), 'Former member'), 'via_agent', u.via_agent, 'label', u.label, 'created_at', u.created_at
  ) order by u.sequence), '[]'::jsonb) into operations
  from private.live_note_updates u where u.file_id = room.file_id and u.session_id = room.session_id
    and (u.sequence > case when full_snapshot then room.snapshot_sequence else since_sequence end
      or full_snapshot and u.sequence = room.snapshot_sequence)
    and u.sequence <= room.sequence;
  return jsonb_build_object('file_id', file.id, 'project_id', file.project_id, 'path', file.path,
    'session_id', room.session_id, 'sequence', room.sequence, 'snapshot_sequence', room.snapshot_sequence,
    'snapshot', case when full_snapshot then room.snapshot else null end,
    'saved_version', room.saved_version, 'active', room.active, 'operations', operations);
end;
$$;
revoke all on function public.read_live_note(uuid, uuid, bigint) from public, anon;
grant execute on function public.read_live_note(uuid, uuid, bigint) to authenticated;

create function public.read_live_note_receipt(project_id uuid, file_id uuid, session_id uuid, mutation_id uuid, request_hash text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
$$;
revoke all on function public.read_live_note_receipt(uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.read_live_note_receipt(uuid, uuid, uuid, uuid, text) to authenticated;

create function public.start_live_note(project_id uuid, file_id uuid, user_id uuid, session_id uuid, base_version bigint, snapshot text)
returns boolean language plpgsql security definer set search_path = '' as $$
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
  perform realtime.send(jsonb_build_object('session_id', start_live_note.session_id), 'changed', 'live:' || file.id::text, true);
  return true;
end;
$$;
revoke all on function public.start_live_note(uuid, uuid, uuid, uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.start_live_note(uuid, uuid, uuid, uuid, bigint, text) to service_role;

create function public.append_live_note(project_id uuid, file_id uuid, session_id uuid, user_id uuid,
  via_agent boolean, expected_sequence bigint, mutation_id uuid, request_hash text, update_data text,
  label text, snapshot text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function public.append_live_note(uuid, uuid, uuid, uuid, boolean, bigint, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.append_live_note(uuid, uuid, uuid, uuid, boolean, bigint, uuid, text, text, text, text) to service_role;

create function public.prepare_live_note_checkpoint(project_id uuid, file_id uuid, session_id uuid, user_id uuid, sequence bigint, source text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.live_editor(prepare_live_note_checkpoint.project_id, prepare_live_note_checkpoint.user_id);
  update private.live_notes n set prepared_sequence = prepare_live_note_checkpoint.sequence, prepared_source = source
    where n.file_id = prepare_live_note_checkpoint.file_id and n.project_id = prepare_live_note_checkpoint.project_id
      and n.session_id = prepare_live_note_checkpoint.session_id and n.active and n.sequence = prepare_live_note_checkpoint.sequence;
  return found;
end;
$$;
revoke all on function public.prepare_live_note_checkpoint(uuid, uuid, uuid, uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.prepare_live_note_checkpoint(uuid, uuid, uuid, uuid, bigint, text) to service_role;

create function public.checkpoint_live_note(project_id uuid, file_id uuid, session_id uuid, sequence bigint, finish boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function public.checkpoint_live_note(uuid, uuid, uuid, bigint, boolean) from public, anon;
grant execute on function public.checkpoint_live_note(uuid, uuid, uuid, bigint, boolean) to authenticated;

create policy "People can receive live signals for readable notes" on realtime.messages for select to authenticated using (
  extension = 'broadcast' and (select realtime.topic()) in (
    select 'live:' || f.id::text from public.project_files f where f.project_id in (select private.readable_project_ids())
  )
);
