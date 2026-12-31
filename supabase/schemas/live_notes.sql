-- Live notes: people and agents changing one note at the same time.
--
-- A room holds a note's shared text as a Yjs document. It belongs to the file's
-- id, so it follows the note through renames. Only the live-notes Edge Function
-- reads and writes Yjs. It passes every change here with the text the document
-- then holds, so Postgres can save that text without it. Nobody opens or
-- finishes a room: the first edit starts it, what people type becomes a file
-- version when they pause, and a room unused for two weeks is folded away,
-- because the file then holds everything it did.
--
-- Always true, and tested in live_notes.test.sql:
--   prepared_source is the document's text at `sequence`.
--   sequence > saved_sequence: some of it was typed live and is not a version yet.
--   file.version > saved_version: a save made outside the room waits to be taken
--     in. Nothing else can be added until it is, and nothing is unsaved then.
--   projects.content_bytes counts text typed live as soon as it is typed.
--   stretch_version is null, or a version of nothing but typing. While it is the
--     newest one, newer typing may still go into it (save_live_text).
-- Every function that changes a room takes its locks in one order: the
-- person's counter when it counts (limits.sql), the project's row, the rows of
-- the people it names as authors (hold_live_authors), and the room's row.
--
-- Rooms from an earlier build of live editing, which only test projects ever
-- had, have no seed_version. Nobody edits in them. Their text becomes a version
-- like any other unsaved text, and then they go. That build did not always keep
-- the text beside the document: such a room stays, and its note cannot be
-- deleted, until the live-notes function has read the document and passed its
-- text to save_earlier_live_note. All that is marked "earlier build" can go when
-- no room without a seed_version is left.

-- The switch. Live editing is off without a row. It is turned on and off with
-- one statement, not a deploy (docs/live-notes.md). `owners` limits it to the
-- projects those people own; null is every project.
create table private.live_settings (
  id boolean primary key default true,
  enabled boolean not null default false,
  owners uuid[],
  constraint live_settings_one_row check (id)
);
alter table private.live_settings enable row level security;
revoke all on table private.live_settings from public, anon, authenticated, service_role;
create policy "The live editing switch is read only through checked functions"
  on private.live_settings for all to anon, authenticated using (false) with check (false);

create function private.live_enabled(project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from private.live_settings s
    join public.projects p on p.id = live_enabled.project_id
    where s.enabled and (s.owners is null or p.owner_id = any (s.owners))
  )
$$;
revoke all on function private.live_enabled(uuid) from public, anon, authenticated;

create table private.live_notes (
  file_id uuid primary key references public.project_files(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  -- Names this document. Starting again from the same text makes a new one.
  session_id uuid not null unique,
  -- The file version its first text came from. Null in a room of an earlier build.
  seed_version bigint,
  sequence bigint not null default 0 check (sequence between 0 and 9007199254740991),
  snapshot_sequence bigint not null default 0 check (snapshot_sequence >= 0 and snapshot_sequence <= sequence),
  snapshot text not null check (octet_length(snapshot) between 1 and 11184812),
  -- The text, as the live-notes function read it from the document.
  prepared_source text check (octet_length(prepared_source) <= 2097152),
  saved_version bigint not null,
  saved_sequence bigint not null default 0 check (saved_sequence >= 0 and saved_sequence <= sequence),
  unsaved_since timestamptz,
  -- Who changed it last: the author of the next version saved from it.
  last_actor_id uuid references auth.users(id) on delete set null,
  last_agent_client_id text check (char_length(last_agent_client_id) <= 255),
  updated_at timestamptz not null default now(),
  stretch_version bigint,
  -- Characters taken out since that version began. It stops counting at 100, which ends the stretch.
  stretch_removed integer not null default 0 check (stretch_removed between 0 and 100),
  constraint live_notes_text_known check (prepared_source is not null or seed_version is null)
);
create index live_notes_project_idx on private.live_notes(project_id);
create index live_notes_last_actor_idx on private.live_notes(last_actor_id);
create index live_notes_updated_at_idx on private.live_notes(updated_at);
alter table private.live_notes enable row level security;
revoke all on private.live_notes from public, anon, authenticated, service_role;
create policy "Rooms are available only through checked functions"
  on private.live_notes for all to anon, authenticated using (false) with check (false);

-- Whose each Yjs client id is. An update names the client that wrote each part,
-- and two writers with one id lose text without an error, so an id belongs to
-- the first person, or agent acting for a person, who writes with it.
create table private.live_note_clients (
  file_id uuid not null references private.live_notes(file_id) on delete cascade,
  client_id bigint not null,
  actor_id uuid references auth.users(id) on delete set null,
  agent_client_id text,
  primary key (file_id, client_id)
);
create index live_note_clients_actor_idx on private.live_note_clients(actor_id);
alter table private.live_note_clients enable row level security;
revoke all on private.live_note_clients from public, anon, authenticated, service_role;
create policy "Writers are available only through checked functions"
  on private.live_note_clients for all to anon, authenticated using (false) with check (false);

-- Each change to a room, and the receipt that answers it again after a lost
-- reply. The room's snapshot takes over `update_data`; the receipt stays for 30
-- days, also when the room is folded away or started again, because a device
-- that comes back must learn whether its last edits arrived.
create table private.live_note_updates (
  file_id uuid not null references public.project_files(id) on delete cascade,
  session_id uuid not null,
  sequence bigint not null,
  mutation_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  update_data text check (octet_length(update_data) <= 4194304),
  actor_id uuid references auth.users(id) on delete set null,
  agent_client_id text check (char_length(agent_client_id) <= 255),
  label text not null check (char_length(label) <= 160),
  created_at timestamptz not null default now(),
  primary key (file_id, session_id, sequence),
  constraint live_note_updates_mutation_key unique (file_id, mutation_id)
);
create index live_note_updates_actor_idx on private.live_note_updates(actor_id);
create index live_note_updates_created_at_idx on private.live_note_updates(created_at);
alter table private.live_note_updates enable row level security;
revoke all on private.live_note_updates from public, anon, authenticated, service_role;
create policy "Live changes are available only through checked functions"
  on private.live_note_updates for all to anon, authenticated using (false) with check (false);

-- Whether people may be editing a note live right now: live editing is on for
-- its project, and the note has a room.
create function private.is_live(project_id uuid, file_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.live_enabled(is_live.project_id) and exists (
    select 1 from private.live_notes n where n.file_id = is_live.file_id and n.project_id = is_live.project_id and n.seed_version is not null)
$$;
revoke all on function private.is_live(uuid, uuid) from public, anon, authenticated;

create function private.is_live_note(path text, kind text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select kind = 'text' and path ~* '\.mdx?$' and path !~* '\.excalidraw\.md$'
$$;
revoke all on function private.is_live_note(text, text) from public, anon, authenticated;

-- Lock a project for a change the Edge Function makes for a person. It passes
-- the person only from a verified access token, and their access is checked
-- again here, because it can end while an edit is on its way.
create function private.lock_project_for_live(project_id uuid, user_id uuid, any_member boolean default false)
returns public.projects
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.projects;
  member_role text;
begin
  select * into p from public.projects where id = lock_project_for_live.project_id for update;
  if p.owner_id = lock_project_for_live.user_id then
    member_role := 'owner';
  else
    select m.role into member_role
    from public.project_members m
    where m.project_id = p.id and m.user_id = lock_project_for_live.user_id and m.accepted_at is not null;
  end if;
  if member_role is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  if member_role not in ('owner', 'editor') and not lock_project_for_live.any_member then
    raise exception 'Changing this project needs editor access' using errcode = '42501';
  end if;
  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;
  if not private.live_enabled(p.id) then
    raise exception 'Live editing is off for this project' using errcode = 'PT409', detail = 'live_off';
  end if;
  return p;
end;
$$;
revoke all on function private.lock_project_for_live(uuid, uuid, boolean) from public, anon, authenticated;

-- Keep the accounts of everyone whose unsaved typing is in these notes, or in
-- every note of the project, until the transaction ends. Deleting an account
-- takes its row first and then every row that names it, rooms among them. So
-- whoever saves someone else's typing takes that person's row before any room,
-- and the two cannot wait for each other. `also` is one more person the caller
-- names. Without `wait` it fails when an account is being deleted.
create function private.hold_live_authors(project_id uuid, file_ids uuid[] default null, also uuid default null, wait boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  authors uuid[] := array(
    select u.actor_id
    from private.live_notes n
    join private.live_note_updates u on u.file_id = n.file_id and u.session_id = n.session_id and u.sequence > n.saved_sequence
    where n.project_id = hold_live_authors.project_id and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    select n.last_actor_id
    from private.live_notes n
    where n.project_id = hold_live_authors.project_id and n.sequence > n.saved_sequence
      and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    -- A version that takes newer text, or is kept as it is, and everyone who typed in it before.
    select w.user_id
    from private.live_notes n
    cross join lateral (
      select v.author_id as user_id from public.file_versions v where v.file_id = n.file_id and v.version = n.stretch_version
      union all
      select c.user_id from public.file_version_coauthors c where c.file_id = n.file_id and c.version = n.stretch_version
    ) w
    where n.project_id = hold_live_authors.project_id
      and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    select hold_live_authors.also
  );
begin
  if hold_live_authors.wait then
    perform 1 from auth.users u where u.id = any (authors) order by u.id for key share;
  else
    perform 1 from auth.users u where u.id = any (authors) order by u.id for key share nowait;
  end if;
end;
$$;
revoke all on function private.hold_live_authors(uuid, uuid[], uuid, boolean) from public, anon, authenticated;

-- Whether typing saved now still belongs to the version that began at
-- `started_at` and was saved last at `saved_at`: up to ten minutes, without a
-- pause of five. It never crosses midnight UTC, because the version history
-- compares whole UTC days.
create function private.continues_stretch(started_at timestamptz, saved_at timestamptz, moment timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select continues_stretch.started_at > continues_stretch.moment - interval '10 minutes'
    and continues_stretch.saved_at > continues_stretch.moment - interval '5 minutes'
    and (continues_stretch.started_at at time zone 'UTC')::date = (continues_stretch.moment at time zone 'UTC')::date
$$;
revoke all on function private.continues_stretch(timestamptz, timestamptz, timestamptz) from public, anon, authenticated;

-- Save what was typed live in these notes, or in every note of the project when
-- `file_ids` is null, as one project revision. Returns the newest revision, or
-- null when nothing changed. The caller has locked the project's row, and no
-- room before hold_live_authors. It does not ask who is calling: it adds
-- nothing, credits each version to whoever typed last, and names everyone else
-- whose typing is in it as a coauthor.
--
-- One stretch of typing is one version. Each save of it gives that version the
-- newer text and the newer number, until it has lasted too long
-- (continues_stretch), 100 characters were taken out, or something needs the
-- version to stay as it is: an agent read it, someone linked to it or pressed
-- Save, or another version came after it. `origin` other than `automatic` and
-- `save` is a change with a version of its own (append_live_note).
create function private.save_live_text(project_id uuid, file_ids uuid[] default null, origin text default 'automatic', origin_version bigint default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  room private.live_notes;
  file public.project_files;
  last_change private.live_note_updates;
  base text;
  new_revision bigint;
  room_version bigint;
  growth bigint;
  newest public.file_versions;
  author uuid;
  -- What people typed, not an agent's edit, a restore or an accepted suggestion.
  typed boolean;
  -- It goes into the newest version, whose writers so far are these.
  continues boolean;
  writers uuid[];
  saved boolean;
begin
  perform private.hold_live_authors(save_live_text.project_id, save_live_text.file_ids);
  for room in
    select n.* from private.live_notes n
    where n.project_id = save_live_text.project_id
      and n.sequence > n.saved_sequence
      and n.prepared_source is not null
      and (save_live_text.file_ids is null or n.file_id = any (save_live_text.file_ids))
    order by n.file_id
    for update
  loop
    select * into file from public.project_files f where f.id = room.file_id;
    base := file.content;
    if file.version <> room.saved_version then
      select v.content into base from public.file_versions v
      where v.file_id = room.file_id and v.version = room.saved_version;
    end if;
    -- The project's size already counts typed text, but not in an earlier build's room.
    growth := case when room.seed_version is null then 0
      else octet_length(coalesce(base, '')) - octet_length(room.prepared_source) end;
    room_version := case when room.prepared_source = file.content then file.version else room.saved_version end;
    saved := room.prepared_source <> file.content and room.prepared_source is distinct from base;
    typed := save_live_text.origin in ('automatic', 'save') and room.last_agent_client_id is null;
    continues := false;

    if saved then
      if new_revision is null then
        -- Heard by the project's change signal (change_signals.sql).
        perform set_config('app.quiet_save', case when typed then 'on' else '' end, true);
        update public.projects p set revision = p.revision + 1, updated_at = now()
        where p.id = room.project_id
        returning p.revision into new_revision;
        perform set_config('app.quiet_save', '', true);
      end if;
      select * into last_change from private.live_note_updates u
      where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence = room.sequence;
      author := coalesce(room.last_actor_id, last_change.actor_id);
      writers := '{}';
      if typed and room.stretch_version = file.version and room.stretch_removed < 100 then
        select * into newest from public.file_versions v where v.file_id = room.file_id and v.version = file.version;
        continues := private.continues_stretch(newest.started_at, newest.created_at, greatest(now(), newest.created_at));
      end if;
      if continues then
        writers := newest.author_id || array(
          select c.user_id from public.file_version_coauthors c where c.file_id = room.file_id and c.version = newest.version order by c.place);
        delete from public.file_version_coauthors c where c.file_id = room.file_id and c.version = newest.version;
        update public.file_versions v
        set version = new_revision, first_version = coalesce(v.first_version, v.version), content = room.prepared_source,
            author_id = author, mutation_id = coalesce(last_change.mutation_id, gen_random_uuid()), origin = save_live_text.origin,
            -- A transaction that waited for the project began before the one it waited for.
            created_at = greatest(now(), v.created_at)
        where v.file_id = room.file_id and v.version = newest.version;
      else
        insert into public.file_versions (file_id, version, project_id, path, content, author_id, agent_client_id, mutation_id, origin, origin_version, started_at)
        values (room.file_id, new_revision, room.project_id, file.path, room.prepared_source, author, room.last_agent_client_id,
          coalesce(last_change.mutation_id, gen_random_uuid()),
          case when save_live_text.origin = 'automatic' and not typed then 'save' else save_live_text.origin end, save_live_text.origin_version,
          case when typed then least(now(), (
            select min(u.created_at) from private.live_note_updates u
            where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence)) end);
      end if;
      insert into public.file_version_coauthors (file_id, version, place, project_id, user_id)
      select room.file_id, new_revision, row_number() over (order by w.before, w.place), room.project_id, w.user_id
      from (
        select false as before, -max(u.sequence) as place, u.actor_id as user_id
        from private.live_note_updates u
        where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence
          and u.actor_id is not null
        group by u.actor_id
        union all
        select true, e.place, e.user_id
        from unnest(writers) with ordinality as e(user_id, place)
        where not exists (
          select 1 from private.live_note_updates u
          where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence
            and u.actor_id = e.user_id)
      ) w
      where w.user_id is distinct from author;
      if file.version = room.saved_version then
        room_version := new_revision;
        growth := growth + octet_length(room.prepared_source) - octet_length(file.content);
        update public.project_files f
        set content = room.prepared_source, version = new_revision, updated_by = author, updated_at = now()
        where f.id = room.file_id;
      else
        -- The file moved on without this text. Only an earlier build's room can
        -- get here. The text goes into the history, and the file keeps its own.
        update public.projects p set revision = p.revision + 1 where p.id = room.project_id
        returning p.revision into new_revision;
        insert into public.file_versions (file_id, version, project_id, path, content, author_id, agent_client_id, mutation_id)
        select v.file_id, new_revision, v.project_id, v.path, v.content, v.author_id, v.agent_client_id, gen_random_uuid()
        from public.file_versions v where v.file_id = room.file_id and v.version = file.version;
        update public.project_files f set version = new_revision where f.id = room.file_id;
      end if;
    end if;

    if growth <> 0 then
      update public.projects p set content_bytes = p.content_bytes + growth where p.id = room.project_id;
    end if;
    if room.seed_version is null then
      delete from private.live_notes n where n.file_id = room.file_id;
    else
      update private.live_notes n
      set saved_version = room_version, saved_sequence = n.sequence, unsaved_since = null,
          stretch_version = case when not saved then n.stretch_version when typed and save_live_text.origin = 'automatic' then new_revision end,
          stretch_removed = case when saved and not continues then 0 else n.stretch_removed end
      where n.file_id = room.file_id;
    end if;
  end loop;
  return new_revision;
end;
$$;
revoke all on function private.save_live_text(uuid, uuid[], text, bigint) from public, anon, authenticated;

-- The version of a file that `version` means now, for a link that is about to
-- be kept: that number, or the version that took newer typing since and had it
-- before. It stays as it is from then on. The caller has checked access and
-- locked the project's row.
create function private.link_version(project_id uuid, file_id uuid, version bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  found_version bigint;
begin
  select v.version into found_version
  from public.file_versions v
  where v.project_id = link_version.project_id and v.file_id = link_version.file_id
    and v.version >= link_version.version and coalesce(v.first_version, v.version) <= link_version.version
  order by v.version
  limit 1;
  if found_version is null then
    raise exception 'No such version of this file' using errcode = '22023';
  end if;
  if exists (select 1 from private.live_notes n where n.file_id = link_version.file_id and n.stretch_version = found_version) then
    perform private.hold_live_authors(link_version.project_id, array[link_version.file_id], (select auth.uid()));
    update private.live_notes n set stretch_version = null where n.file_id = link_version.file_id;
  end if;
  return found_version;
end;
$$;
revoke all on function private.link_version(uuid, uuid, bigint) from public, anon, authenticated;

-- A person's name as the people in their projects see it everywhere: without one, their address (list_members).
create function private.live_actor_name(user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select private.person_name(u.raw_user_meta_data, u.email::text) from auth.users u where u.id = live_actor_name.user_id), 'Former member')
$$;
revoke all on function private.live_actor_name(uuid) from public, anon, authenticated;

-- What a note's live editor needs: whether live editing is on, the saved
-- version, and the room, or null before the first edit. `since_session` and
-- `since_sequence` are what the caller already has; the answer then holds only
-- what is newer, or the whole document when that is not enough. With the whole
-- document comes who each Yjs client id belongs to, so the app can say who
-- wrote a passage. Changes since then that the snapshot already holds are still
-- listed, up to 500 of them, without their update: they say who changed the
-- note while the person was away.
--
-- `earlier` is there only for a room of an earlier build whose text was never
-- read from its document: the live-notes function reads it and calls
-- save_earlier_live_note. For the app such a note has no room.
create function private.read_live_note(project_id uuid, file_id uuid, since_session uuid default null, since_sequence bigint default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_role text;
  file public.project_files;
  room private.live_notes;
  earlier jsonb;
  enabled boolean;
  whole boolean;
  after_sequence bigint;
  operations jsonb;
  writers jsonb;
begin
  perform private.require_user();
  caller_role := private.project_role(read_live_note.project_id);
  if caller_role is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  select * into file from public.project_files f
  where f.id = read_live_note.file_id and f.project_id = read_live_note.project_id;
  if file.id is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  enabled := private.live_enabled(file.project_id);
  if enabled then
    select * into room from private.live_notes n where n.file_id = file.id and n.seed_version is not null;
    select jsonb_build_object('earlier', jsonb_build_object(
      'session_id', n.session_id,
      'snapshot', n.snapshot,
      'updates', (select coalesce(jsonb_agg(u.update_data order by u.sequence), '[]'::jsonb) from private.live_note_updates u
        where u.file_id = n.file_id and u.session_id = n.session_id and u.sequence > n.snapshot_sequence and u.update_data is not null)
    )) into earlier
    from private.live_notes n
    where n.file_id = file.id and n.seed_version is null and n.prepared_source is null and n.sequence > 0;
  end if;
  if room.file_id is not null then
    whole := read_live_note.since_session is distinct from room.session_id
      or read_live_note.since_sequence is null
      or read_live_note.since_sequence < room.snapshot_sequence
      or read_live_note.since_sequence > room.sequence;
    after_sequence := case
      when not whole then read_live_note.since_sequence
      when read_live_note.since_session = room.session_id and read_live_note.since_sequence < room.snapshot_sequence
        then least(room.snapshot_sequence, greatest(read_live_note.since_sequence, room.sequence - 500))
      else room.snapshot_sequence
    end;
    select coalesce(jsonb_agg(jsonb_build_object(
      'sequence', u.sequence,
      'mutation_id', u.mutation_id,
      'update', u.update_data,
      'actor_id', u.actor_id,
      'actor_name', private.live_actor_name(u.actor_id),
      'via_agent', u.agent_client_id is not null,
      'agent_name', private.agent_name(u.agent_client_id),
      'label', u.label,
      'created_at', u.created_at
    ) order by u.sequence), '[]'::jsonb) into operations
    from private.live_note_updates u
    where u.file_id = room.file_id
      and u.session_id = room.session_id
      and u.sequence > after_sequence;
    if whole then
      select coalesce(jsonb_agg(jsonb_build_object(
        'actor_id', w.actor_id,
        'actor_name', private.live_actor_name(w.actor_id),
        'via_agent', w.agent_client_id is not null,
        'agent_name', private.agent_name(w.agent_client_id),
        'client_ids', w.client_ids
      )), '[]'::jsonb) into writers
      from (
        select c.actor_id, c.agent_client_id, jsonb_agg(c.client_id) as client_ids
        from private.live_note_clients c
        where c.file_id = room.file_id
        group by c.actor_id, c.agent_client_id
      ) w;
    end if;
  end if;
  return jsonb_build_object(
    'enabled', enabled,
    'can_edit', caller_role in ('owner', 'editor') and not exists (
      select 1 from public.projects p where p.id = file.project_id and p.archived_at is not null),
    'path', file.path,
    'version', file.version,
    'room', case when room.file_id is not null then jsonb_build_object(
      'session_id', room.session_id,
      'seed_version', room.seed_version,
      'sequence', room.sequence,
      'snapshot_sequence', room.snapshot_sequence,
      'snapshot', case when whole then room.snapshot end,
      'saved_version', room.saved_version,
      'saved_sequence', room.saved_sequence,
      'operations', operations,
      'writers', writers
    ) end
  ) || coalesce(earlier, '{}'::jsonb);
end;
$$;
revoke all on function private.read_live_note(uuid, uuid, uuid, bigint) from public, anon;
grant execute on function private.read_live_note(uuid, uuid, uuid, bigint) to authenticated;

create function public.read_live_note(project_id uuid, file_id uuid, since_session uuid default null, since_sequence bigint default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.read_live_note(project_id, file_id, since_session, since_sequence)
$$;
revoke all on function public.read_live_note(uuid, uuid, uuid, bigint) from public, anon;
grant execute on function public.read_live_note(uuid, uuid, uuid, bigint) to authenticated;

-- The answer to a change that already arrived, or null. It works while live
-- editing is off and after the room is gone.
create function private.read_live_note_receipt(project_id uuid, file_id uuid, mutation_id uuid, request_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  receipt private.live_note_updates;
begin
  if private.project_role(read_live_note_receipt.project_id) is null or not exists (
    select 1 from public.project_files f
    where f.id = read_live_note_receipt.file_id and f.project_id = read_live_note_receipt.project_id
  ) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  select * into receipt from private.live_note_updates u
  where u.file_id = read_live_note_receipt.file_id and u.mutation_id = read_live_note_receipt.mutation_id;
  if receipt.mutation_id is null then
    return null;
  end if;
  if receipt.actor_id is distinct from uid or receipt.request_hash <> read_live_note_receipt.request_hash then
    raise exception 'This mutation id was already used for a different change' using errcode = '22023';
  end if;
  return jsonb_build_object('status', 'applied', 'sequence', receipt.sequence, 'version', (
    select v.version from public.file_versions v
    where v.file_id = receipt.file_id and v.mutation_id = receipt.mutation_id
    order by v.version desc limit 1
  ));
end;
$$;
revoke all on function private.read_live_note_receipt(uuid, uuid, uuid, text) from public, anon;
grant execute on function private.read_live_note_receipt(uuid, uuid, uuid, text) to authenticated;

create function public.read_live_note_receipt(project_id uuid, file_id uuid, mutation_id uuid, request_hash text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.read_live_note_receipt(project_id, file_id, mutation_id, request_hash)
$$;
revoke all on function public.read_live_note_receipt(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.read_live_note_receipt(uuid, uuid, uuid, text) to authenticated;

-- Start a note's room from its saved text. With `replace_session`, start it
-- again from the same text, for a document whose history is full. False when
-- something changed since the service looked: it then looks again.
create function private.start_live_note(project_id uuid, file_id uuid, user_id uuid, session_id uuid, source text, snapshot text,
  replace_session uuid default null, expected_sequence bigint default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.projects := private.lock_project_for_live(start_live_note.project_id, start_live_note.user_id);
  file public.project_files;
  room private.live_notes;
begin
  select * into file from public.project_files f where f.id = start_live_note.file_id and f.project_id = p.id;
  if file.id is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  if not private.is_live_note(file.path, file.kind) then
    raise exception 'Live editing needs a Markdown or MDX note' using errcode = '22023';
  end if;
  perform private.hold_live_authors(p.id, array[file.id]);
  select * into room from private.live_notes n where n.file_id = file.id for update;
  if start_live_note.replace_session is null then
    if room.file_id is not null and room.seed_version is null then
      -- An earlier build's room goes as soon as its text is a version.
      perform private.save_live_text(p.id, array[file.id]);
      delete from private.live_notes n where n.file_id = file.id and n.sequence = 0;
      select * into room from private.live_notes n where n.file_id = file.id;
      select * into file from public.project_files f where f.id = file.id;
    end if;
    if room.file_id is not null then
      return false;
    end if;
  else
    if room.session_id is distinct from start_live_note.replace_session or room.sequence is distinct from start_live_note.expected_sequence then
      return false;
    end if;
    perform private.save_live_text(p.id, array[file.id]);
    select * into file from public.project_files f where f.id = file.id;
  end if;
  if file.content is distinct from start_live_note.source then
    return false;
  end if;
  delete from private.live_notes n where n.file_id = file.id;
  insert into private.live_notes (file_id, project_id, session_id, seed_version, snapshot, prepared_source, saved_version)
  values (file.id, p.id, start_live_note.session_id, file.version, start_live_note.snapshot, file.content, file.version);
  perform realtime.send(jsonb_build_object('session_id', start_live_note.session_id), 'changed', 'live:' || file.id::text, true);
  return true;
end;
$$;
revoke all on function private.start_live_note(uuid, uuid, uuid, uuid, text, text, uuid, bigint) from public, anon, authenticated;
grant execute on function private.start_live_note(uuid, uuid, uuid, uuid, text, text, uuid, bigint) to service_role;

create function public.start_live_note(project_id uuid, file_id uuid, user_id uuid, session_id uuid, source text, snapshot text,
  replace_session uuid default null, expected_sequence bigint default null)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select private.start_live_note(project_id, file_id, user_id, session_id, source, snapshot, replace_session, expected_sequence)
$$;
revoke all on function public.start_live_note(uuid, uuid, uuid, uuid, text, text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.start_live_note(uuid, uuid, uuid, uuid, text, text, uuid, bigint) to service_role;

-- Add one change the service has checked, with the text the document then
-- holds. With `take_in_version`, the change is what a save made outside the
-- room did to the text, credited to whoever saved it. An agent's edit becomes a
-- version at once, so it counts as a save of the person it acts for. So does a
-- change with an `origin` (`restore`, `revert` or `review`, see files.sql).
-- `removed` is how many characters the change took out.
--   applied  it is in; `version` is the file version it became by itself
--   retry    the room moved on: read it again and work the change out again
--   behind   take in the save made outside first
create function private.append_live_note(project_id uuid, file_id uuid, session_id uuid, user_id uuid, agent_client_id text,
  expected_sequence bigint, mutation_id uuid, request_hash text, label text, update_data text, source text, client_ids bigint[],
  snapshot text default null, take_in_version bigint default null, removed integer default 0, origin text default null, origin_version bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  taking_in boolean := append_live_note.take_in_version is not null;
  -- It becomes a version of its own, with only this change in it.
  saves boolean := (append_live_note.agent_client_id is not null or append_live_note.origin is not null) and append_live_note.take_in_version is null;
  p public.projects;
  receipt private.live_note_updates;
  room private.live_notes;
  file public.project_files;
  author uuid := append_live_note.user_id;
  agent text := append_live_note.agent_client_id;
  next_sequence bigint;
  growth bigint;
  new_version bigint;
begin
  if saves then
    perform private.count_limit(author, 'saves_per_minute', 0);
  end if;
  -- Anyone in the project may take a save in: it adds nothing of theirs.
  p := private.lock_project_for_live(append_live_note.project_id, author, taking_in);
  select * into receipt from private.live_note_updates u
  where u.file_id = append_live_note.file_id and u.mutation_id = append_live_note.mutation_id;
  if receipt.mutation_id is not null then
    if receipt.actor_id is distinct from author or receipt.request_hash <> append_live_note.request_hash then
      raise exception 'This mutation id was already used for a different change' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'applied', 'sequence', receipt.sequence);
  end if;

  perform private.hold_live_authors(p.id, array[append_live_note.file_id], case when taking_in then (
    select v.author_id from public.file_versions v
    where v.file_id = append_live_note.file_id and v.version = append_live_note.take_in_version and v.project_id = p.id
  ) else author end);
  select * into room from private.live_notes n
  where n.file_id = append_live_note.file_id and n.project_id = p.id and n.seed_version is not null
  for update;
  if room.session_id is distinct from append_live_note.session_id then
    raise exception 'This note was started again since these edits were made' using errcode = 'PT409', detail = 'live_changed';
  end if;
  if room.sequence <> append_live_note.expected_sequence then
    return jsonb_build_object('status', 'retry');
  end if;
  if coalesce(octet_length(append_live_note.update_data), 0) = 0 or append_live_note.source is null or append_live_note.label is null then
    raise exception 'A checked update is required' using errcode = '22023';
  end if;

  select * into file from public.project_files f where f.id = room.file_id;
  if taking_in then
    if file.version <> append_live_note.take_in_version or file.version <= room.saved_version
      or file.content <> append_live_note.source or room.sequence > room.saved_sequence then
      return jsonb_build_object('status', 'retry');
    end if;
    select v.author_id, v.agent_client_id into author, agent
    from public.file_versions v
    where v.file_id = file.id and v.version = file.version;
  elsif file.version > room.saved_version then
    return jsonb_build_object('status', 'behind');
  end if;

  growth := octet_length(append_live_note.source) - octet_length(room.prepared_source);
  if not taking_in and growth > 0 and p.content_bytes + growth > 67108864 then
    raise exception 'A project can hold at most 64 MiB of files' using errcode = '54000';
  end if;

  insert into private.live_note_clients (file_id, client_id, actor_id, agent_client_id)
  select room.file_id, c.id, author, agent from unnest(append_live_note.client_ids) as c(id)
  on conflict on constraint live_note_clients_pkey do nothing;
  if exists (
    select 1 from private.live_note_clients c
    where c.file_id = room.file_id
      and c.client_id = any (append_live_note.client_ids)
      and (c.actor_id is distinct from author or c.agent_client_id is distinct from agent)
  ) then
    raise exception 'These edits use another writer''s id' using errcode = 'PT409', detail = 'live_writer';
  end if;

  if saves then
    -- What people typed is a version of its own before an agent changes it, so
    -- undoing the agent keeps it.
    perform private.save_live_text(p.id, array[room.file_id]);
    -- That can be the very version being brought back, which then has other text and another number.
    if append_live_note.origin_version is not null and not exists (
      select 1 from public.file_versions v where v.file_id = room.file_id and v.version = append_live_note.origin_version
    ) then
      return jsonb_build_object('status', 'retry');
    end if;
    perform private.count_limit(author, 'saves_per_minute', 1);
  elsif not taking_in and append_live_note.removed >= 100 and not exists (
    select 1 from public.file_versions v
    where v.file_id = file.id and v.version = file.version and v.created_at > now() - interval '2 seconds'
  ) then
    -- So is what was there before a large deletion. Many of those in a row save once in two seconds.
    perform private.save_live_text(p.id, array[room.file_id]);
  end if;

  next_sequence := room.sequence + 1;
  insert into private.live_note_updates (file_id, session_id, sequence, mutation_id, request_hash, update_data, actor_id, agent_client_id, label)
  values (room.file_id, room.session_id, next_sequence, append_live_note.mutation_id, append_live_note.request_hash,
    case when append_live_note.snapshot is null then append_live_note.update_data end, author, agent, append_live_note.label);
  update private.live_notes n
  set sequence = next_sequence,
      prepared_source = append_live_note.source,
      snapshot = coalesce(append_live_note.snapshot, n.snapshot),
      snapshot_sequence = case when append_live_note.snapshot is null then n.snapshot_sequence else next_sequence end,
      saved_version = case when taking_in then file.version else n.saved_version end,
      saved_sequence = case when taking_in then next_sequence else n.saved_sequence end,
      unsaved_since = case when taking_in then null else coalesce(n.unsaved_since, now()) end,
      last_actor_id = author,
      last_agent_client_id = agent,
      stretch_removed = case when taking_in then n.stretch_removed
        else least(n.stretch_removed + least(greatest(append_live_note.removed, 0), 100), 100) end,
      updated_at = now()
  where n.file_id = room.file_id;
  if append_live_note.snapshot is not null then
    update private.live_note_updates u set update_data = null
    where u.file_id = room.file_id and u.session_id = room.session_id and u.update_data is not null;
  end if;
  if not taking_in and growth <> 0 then
    update public.projects set content_bytes = content_bytes + growth where id = p.id;
  end if;

  if saves then
    perform private.save_live_text(p.id, array[room.file_id], coalesce(append_live_note.origin, 'save'), append_live_note.origin_version);
    select n.saved_version into new_version from private.live_notes n where n.file_id = room.file_id;
    if agent is not null then
      perform private.show_agent_activity(array[room.file_id], author, agent);
    end if;
  end if;
  perform realtime.send(jsonb_build_object('session_id', room.session_id, 'sequence', next_sequence), 'changed', 'live:' || room.file_id::text, true);
  return jsonb_build_object('status', 'applied', 'sequence', next_sequence, 'version', new_version);
end;
$$;
revoke all on function private.append_live_note(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint) from public, anon, authenticated;
grant execute on function private.append_live_note(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint) to service_role;

create function public.append_live_note(project_id uuid, file_id uuid, session_id uuid, user_id uuid, agent_client_id text,
  expected_sequence bigint, mutation_id uuid, request_hash text, label text, update_data text, source text, client_ids bigint[],
  snapshot text default null, take_in_version bigint default null, removed integer default 0, origin text default null, origin_version bigint default null)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.append_live_note(project_id, file_id, session_id, user_id, agent_client_id, expected_sequence, mutation_id,
    request_hash, label, update_data, source, client_ids, snapshot, take_in_version, removed, origin, origin_version)
$$;
revoke all on function public.append_live_note(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint) from public, anon, authenticated;
grant execute on function public.append_live_note(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint) to service_role;

-- Save what is typed live in a note so far, and return its version. The app
-- calls it when typing pauses, and with `chosen` when a person presses Save;
-- agents before they read. The version a person chose or an agent read stays as
-- it is: an agent's answer names it, and its next change is compared with that
-- text. Someone who cannot edit saves nothing, but what their agent read stays too.
create function private.save_live_note(project_id uuid, file_id uuid, chosen boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_role text;
  current_version bigint;
  stays boolean := save_live_note.chosen or private.is_oauth_client();
begin
  perform private.require_user();
  caller_role := private.project_role(save_live_note.project_id);
  if caller_role in ('owner', 'editor') and exists (
    select 1 from private.live_notes n
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id
      and (n.sequence > n.saved_sequence and n.prepared_source is not null or stays and n.stretch_version is not null)
  ) then
    perform private.check_limit('saves_per_minute');
    -- An archived project has nothing left to save, but a version of it can still be read.
    perform private.lock_project_for_edit(save_live_note.project_id, true);
    perform private.save_live_text(save_live_note.project_id, array[save_live_note.file_id], case when save_live_note.chosen then 'save' else 'automatic' end);
    if save_live_note.chosen then
      -- The text can have saved itself just before.
      update public.file_versions v set origin = 'save'
      from private.live_notes n
      join public.project_files f on f.id = n.file_id
      where n.file_id = save_live_note.file_id and v.file_id = n.file_id and v.version = n.stretch_version and v.version = f.version;
    end if;
    if stays then
      update private.live_notes n set stretch_version = null
      where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id;
    end if;
  elsif caller_role in ('commenter', 'viewer') and private.is_oauth_client() and exists (
    select 1 from private.live_notes n
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id and n.stretch_version is not null
  ) then
    perform private.check_limit('saves_per_minute');
    perform 1 from public.projects p where p.id = save_live_note.project_id for update;
    perform private.hold_live_authors(save_live_note.project_id, array[save_live_note.file_id], (select auth.uid()));
    update private.live_notes n set stretch_version = null
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id;
  end if;
  select f.version into current_version from public.project_files f
  where f.id = save_live_note.file_id and f.project_id = save_live_note.project_id and caller_role is not null;
  if current_version is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  return jsonb_build_object('status', 'saved', 'version', current_version);
end;
$$;
revoke all on function private.save_live_note(uuid, uuid, boolean) from public, anon;
grant execute on function private.save_live_note(uuid, uuid, boolean) to authenticated;

create function public.save_live_note(project_id uuid, file_id uuid, chosen boolean default false)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.save_live_note(project_id, file_id, chosen)
$$;
revoke all on function public.save_live_note(uuid, uuid, boolean) from public, anon;
grant execute on function public.save_live_note(uuid, uuid, boolean) to authenticated;

-- The text of an earlier build's room, read from its document by the live-notes
-- function. It becomes a version and the room goes. False when someone else was
-- first.
create function private.save_earlier_live_note(project_id uuid, file_id uuid, user_id uuid, session_id uuid, source text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.projects := private.lock_project_for_live(save_earlier_live_note.project_id, save_earlier_live_note.user_id);
begin
  if save_earlier_live_note.source is null then
    raise exception 'The note''s text is required' using errcode = '22023';
  end if;
  perform private.hold_live_authors(p.id, array[save_earlier_live_note.file_id]);
  update private.live_notes n set prepared_source = save_earlier_live_note.source
  where n.file_id = save_earlier_live_note.file_id and n.project_id = p.id and n.session_id = save_earlier_live_note.session_id
    and n.seed_version is null and n.prepared_source is null and n.sequence > 0;
  if not found then
    return false;
  end if;
  perform private.save_live_text(p.id, array[save_earlier_live_note.file_id]);
  return true;
end;
$$;
revoke all on function private.save_earlier_live_note(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.save_earlier_live_note(uuid, uuid, uuid, uuid, text) to service_role;

create function public.save_earlier_live_note(project_id uuid, file_id uuid, user_id uuid, session_id uuid, source text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select private.save_earlier_live_note(project_id, file_id, user_id, session_id, source)
$$;
revoke all on function public.save_earlier_live_note(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.save_earlier_live_note(uuid, uuid, uuid, uuid, text) to service_role;

-- One request to the live-notes function, counted before it reads a document.
-- Large updates and documents count for more. A request counts even when what
-- it asks for is refused.
create function public.count_live_request(weight integer)
returns void
language sql
security invoker
set search_path = ''
as $$
  select private.check_limit('live_requests_per_minute', least(greatest(weight, 1), 1000))
$$;
revoke all on function public.count_live_request(integer) from public, anon;
grant execute on function public.count_live_request(integer) to authenticated;

-- Once a minute: saves text whose devices went away before saving it, removes
-- presence that ended and receipts older than 30 days, and folds away rooms
-- unused for two weeks. A project being changed right now waits a minute, and so
-- does one with typing of someone whose account is being deleted.
create function private.sweep_live_notes()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  due record;
begin
  for due in
    select n.project_id, array_agg(n.file_id) as file_ids
    from private.live_notes n
    where n.sequence > n.saved_sequence and n.prepared_source is not null
      and (n.updated_at < now() - interval '30 seconds' or n.unsaved_since < now() - interval '2 minutes')
    group by n.project_id
    order by min(n.updated_at)
    limit 100
  loop
    perform 1 from public.projects p where p.id = due.project_id for update skip locked;
    if found then
      begin
        perform private.hold_live_authors(due.project_id, due.file_ids, wait => false);
        perform private.save_live_text(due.project_id, due.file_ids);
      exception when lock_not_available then
        null;
      when others then
        raise warning 'Saving live notes in project % failed: %', due.project_id, sqlerrm;
      end;
    end if;
  end loop;

  -- Nothing below waits for a row someone else is changing, so it cannot block them.
  delete from private.live_note_presence p using (
    select o.file_id, o.actor_id, o.peer_id from private.live_note_presence o
    where o.expires_at < now() - interval '5 minutes'
    for update skip locked
  ) old
  where p.file_id = old.file_id and p.actor_id = old.actor_id and p.peer_id = old.peer_id;
  delete from private.live_note_updates u using (
    select o.file_id, o.session_id, o.sequence from private.live_note_updates o
    where o.created_at < now() - interval '30 days'
      -- A room still open keeps the updates its snapshot does not hold yet.
      and (o.update_data is null or not exists (
        select 1 from private.live_notes n where n.file_id = o.file_id and n.session_id = o.session_id))
    order by o.created_at
    limit 5000
    for update of o skip locked
  ) old
  where u.file_id = old.file_id and u.session_id = old.session_id and u.sequence = old.sequence;
  delete from private.live_notes n where n.file_id in (
    select o.file_id from private.live_notes o
    where o.sequence = o.saved_sequence and (o.updated_at < now() - interval '14 days' or o.seed_version is null)
    limit 200
    for update skip locked
  );
end;
$$;
revoke all on function private.sweep_live_notes() from public, anon, authenticated;

select cron.schedule('sweep-live-notes', '* * * * *', $$select private.sweep_live_notes()$$);

-- Whether the caller may hear about a note's live changes. It reads the file id
-- from the topic, so joining does not list every file the person can read.
create function private.can_hear_live_note(topic text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if can_hear_live_note.topic is null
    or can_hear_live_note.topic !~ '^live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (
    select 1 from public.project_files f
    where f.id = substr(can_hear_live_note.topic, 6)::uuid and private.project_role(f.project_id) is not null
  );
end;
$$;
revoke all on function private.can_hear_live_note(text) from public, anon;
grant execute on function private.can_hear_live_note(text) to authenticated;

create policy "People can receive live signals for readable notes" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and (select private.can_hear_live_note((select realtime.topic()))));
