-- Agent changes: the file versions agents saved in a project, for the app's
-- Agent changes view, and each person's marker of how far they have looked
-- there, so the project can show how many are new to them.

-- The project revision up to which a person has looked at a project's agent
-- changes: versions above it are new to them. One row per person and
-- project. Its person reads it while they can read the project; only
-- mark_agent_changes_seen writes it.
create table public.agent_changes_seen (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seen_version bigint not null,
  seen_at timestamptz not null default now(),
  primary key (project_id, user_id),
  constraint agent_changes_seen_version_nonnegative check (seen_version >= 0)
);

create index agent_changes_seen_user_id_idx on public.agent_changes_seen (user_id);

alter table public.agent_changes_seen enable row level security;

revoke all on table public.agent_changes_seen from anon, authenticated;
grant select on table public.agent_changes_seen to authenticated;

create policy "People can read their own agent changes marker"
  on public.agent_changes_seen
  for select
  to authenticated
  using (user_id = (select auth.uid()) and project_id in (select private.readable_project_ids()));

-- The project, when the caller can read it, or an error that says the same
-- for a missing project and one they cannot read.
create function private.agent_changes_project(project_id uuid)
returns public.projects
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.projects;
begin
  perform private.require_user();
  select * into p from public.projects where id = agent_changes_project.project_id;
  if p.id is null or private.project_role(p.id) is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  return p;
end;
$$;

revoke all on function private.agent_changes_project(uuid) from public, anon;
grant execute on function private.agent_changes_project(uuid) to authenticated;

-- The caller's marker in a project, or 0 before they first look.
create function private.agent_changes_seen_version(project_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.seen_version from public.agent_changes_seen s
     where s.project_id = agent_changes_seen_version.project_id and s.user_id = (select auth.uid())),
    0
  )
$$;

revoke all on function private.agent_changes_seen_version(uuid) from public, anon, authenticated;

-- A D2 diagram's generated files, which the app's file tree hides as part of
-- the diagram, so Agent changes leaves them out too: `x.excalidraw` (its
-- canvas) and `x.d2.json` (its layout) while `x.d2` is in the project, or
-- when an agent saved `x.d2` with them (so a deleted diagram's stay out).
create function private.is_d2_generated(project_id uuid, path text, version bigint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from (
      select case
        when lower(right(is_d2_generated.path, 8)) = '.d2.json' then left(is_d2_generated.path, -5)
        when right(is_d2_generated.path, 11) = '.excalidraw' then left(is_d2_generated.path, -11) || '.d2'
      end as source
    ) d
    where d.source is not null
      and (
        exists (
          select 1 from public.project_files f
          where f.project_id = is_d2_generated.project_id and left(f.path, -3) = left(d.source, -3)
            and lower(right(f.path, 3)) = '.d2'
        )
        or exists (
          select 1 from public.file_versions s
          where s.project_id = is_d2_generated.project_id
            and s.version = is_d2_generated.version
            and s.agent_client_id is not null
            and left(s.path, -3) = left(d.source, -3)
            and lower(right(s.path, 3)) = '.d2'
        )
      )
  )
$$;

revoke all on function private.is_d2_generated(uuid, text, bigint) from public, anon, authenticated;

-- A project's file versions saved by agents, newest first, for anyone who
-- can read the project, without their contents (get_agent_change has those,
-- one change at a time). A page holds the `max_count` newest revisions with
-- agent versions (1 to 50, 20 by default) below `before` when it is given,
-- with every file saved at each of them, so a save of several files is never
-- split between pages, and at most 100 changes unless its first save alone
-- has more; `more` says whether older ones remain. A D2 diagram's generated
-- files are left out. Each change has the person and the agent's name (never
-- its client id), the size of its content in bytes (null when deleted), the
-- file's previous version with its size and whether its content is the same
-- (null when the agent created the file), whether it is still the file's
-- latest version, and the thread whose reply links it. `seen` is the
-- caller's marker: changes above it are new to them.
create function private.list_agent_changes(project_id uuid, before bigint default null, max_count integer default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.projects := private.agent_changes_project(list_agent_changes.project_id);
  page_size integer := least(greatest(coalesce(list_agent_changes.max_count, 20), 1), 50);
  max_rows constant integer := 100;
  revisions bigint[];
  more boolean;
begin
  -- The newest saves below `before`, one more than a page, each with how
  -- many changes it and the newer ones hold; the page is those up to
  -- `page_size` saves and `max_rows` changes, and always the first.
  select
    coalesce(array_agg(s.version order by s.version desc) filter (where s.n <= page_size and (s.n = 1 or s.total <= max_rows)), '{}'),
    count(*) filter (where s.n > page_size or (s.n > 1 and s.total > max_rows)) > 0
  into revisions, more
  from (
    select c.version, row_number() over (order by c.version desc) as n, sum(c.changes) over (order by c.version desc) as total
    from (
      select v.version, count(*) as changes
      from public.file_versions v
      where v.project_id = p.id
        and v.agent_client_id is not null
        and (list_agent_changes.before is null or v.version < list_agent_changes.before)
        and not private.is_d2_generated(p.id, v.path, v.version)
      group by v.version
      order by v.version desc
      limit page_size + 1
    ) c
  ) s;
  return jsonb_build_object(
    'project_id', p.id,
    'revision', p.revision,
    'seen', private.agent_changes_seen_version(p.id),
    'more', more,
    'changes', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'file_id', v.file_id,
           'version', v.version,
           'path', v.path,
           'deleted', v.deleted,
           'kind', v.kind, 'asset_id', v.asset_id, 'asset', v.asset,
           'size', case when v.kind = 'image' then (v.asset ->> 'byte_length')::bigint else octet_length(v.content) end,
           'created_at', v.created_at,
           'author', private.comment_person(v.author_id),
           'agent', private.agent_name(v.agent_client_id),
           'latest', not exists (
             select 1 from public.file_versions n where n.file_id = v.file_id and n.version > v.version
           ),
           'previous', (
             select jsonb_build_object(
               'version', pv.version,
               'path', pv.path,
               'deleted', pv.deleted,
               'kind', pv.kind, 'asset_id', pv.asset_id, 'asset', pv.asset,
               'size', case when pv.kind = 'image' then (pv.asset ->> 'byte_length')::bigint else octet_length(pv.content) end,
               'same_content', pv.content is not distinct from v.content and pv.asset_id is not distinct from v.asset_id
             )
             from public.file_versions pv
             where pv.file_id = v.file_id and pv.version < v.version
             order by pv.version desc
             limit 1
           ),
           'thread', (
             select jsonb_build_object(
               'id', t.id,
               'comment_id', c.id,
               'opening', (
                 select left(o.body, 200) from public.comments o
                 where o.thread_id = t.id
                 order by o.created_at, o.id
                 limit 1
               )
             )
             from public.comments c
             join public.comment_threads t on t.id = c.thread_id
             where c.project_id = p.id
               and t.file_id = v.file_id
               and c.file_version = v.version
               and c.deleted_at is null
             order by c.created_at, c.id
             limit 1
           )
         )
         order by v.version desc, v.path
       )
       from public.file_versions v
       where v.project_id = p.id
         and v.agent_client_id is not null
         and v.version = any (revisions)
         and not private.is_d2_generated(p.id, v.path, v.version)),
      '[]'::jsonb
    )
  );
end;
$$;

revoke all on function private.list_agent_changes(uuid, bigint, integer) from public, anon;
grant execute on function private.list_agent_changes(uuid, bigint, integer) to authenticated;

create function public.list_agent_changes(project_id uuid, before bigint default null, max_count integer default 20)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.list_agent_changes(project_id, before, max_count)
$$;

revoke all on function public.list_agent_changes(uuid, bigint, integer) from public, anon;
grant execute on function public.list_agent_changes(uuid, bigint, integer) to authenticated;

-- The numbers of one file's versions that agents saved, for the version
-- history, for anyone who can read the project. Which agent it was stays out,
-- as in every other answer.
create function private.list_agent_versions(project_id uuid, file_id uuid)
returns bigint[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.projects := private.agent_changes_project(list_agent_versions.project_id);
begin
  return (
    select coalesce(array_agg(v.version order by v.version desc), '{}')
    from public.file_versions v
    where v.file_id = list_agent_versions.file_id
      and v.project_id = p.id
      and v.agent_client_id is not null
  );
end;
$$;

revoke all on function private.list_agent_versions(uuid, uuid) from public, anon;
grant execute on function private.list_agent_versions(uuid, uuid) to authenticated;

create function public.list_agent_versions(project_id uuid, file_id uuid)
returns bigint[]
language sql
stable
security invoker
set search_path = ''
as $$
  select private.list_agent_versions(project_id, file_id)
$$;

revoke all on function public.list_agent_versions(uuid, uuid) from public, anon;
grant execute on function public.list_agent_versions(uuid, uuid) to authenticated;

-- One agent change's content and its file's previous version's (null when
-- the agent created the file), for the view's diff, to anyone who can read
-- the project. A pair of more than 1 MiB together is too large for a diff
-- and refused (54000). With `previous_only`, for Revert, only the previous
-- version's content comes (`content` is null), at any size.
create function private.get_agent_change(project_id uuid, file_id uuid, version bigint, previous_only boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.projects := private.agent_changes_project(get_agent_change.project_id);
  v public.file_versions;
  pv public.file_versions;
begin
  select * into v from public.file_versions x
  where x.file_id = get_agent_change.file_id
    and x.version = get_agent_change.version
    and x.project_id = p.id
    and x.agent_client_id is not null;
  if v.file_id is null then
    raise exception 'No such agent change' using errcode = '22023';
  end if;
  select * into pv from public.file_versions x
  where x.file_id = v.file_id and x.version < v.version
  order by x.version desc
  limit 1;
  -- The caller may not have pulled a new drawing at the old name yet.
  if get_agent_change.previous_only and lower(right(v.path, 3)) = '.d2'
    and (v.deleted or v.path <> pv.path) and exists (
      select 1 from public.project_files f
      where f.project_id = p.id and f.version > v.version
        and f.path in (left(pv.path, -3) || '.excalidraw', pv.path || '.json')
    ) then
    raise exception 'A newer file uses the diagram name. Sync this project before reverting.' using errcode = '22023';
  end if;
  if not coalesce(get_agent_change.previous_only, false)
    and coalesce(octet_length(v.content), 0) + coalesce(octet_length(pv.content), 0) > 1048576 then
    raise exception 'Too large to show here' using errcode = '54000';
  end if;
  return jsonb_build_object(
    'file_id', v.file_id,
    'version', v.version,
    'kind', v.kind, 'asset_id', v.asset_id, 'asset', v.asset,
    'content', case when coalesce(get_agent_change.previous_only, false) then null else v.content end,
    'previous', case when pv.file_id is not null then jsonb_build_object('version', pv.version, 'content', pv.content, 'kind', pv.kind, 'asset_id', pv.asset_id, 'asset', pv.asset) end
  ) || case when get_agent_change.previous_only and lower(right(v.path, 3)) = '.d2' then
    -- Only Revert needs the files hidden from the list. Match the exact
    -- save, never a later drawing that happens to share the same name.
    jsonb_build_object('companions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'file_id', c.file_id, 'path', c.path, 'deleted', c.deleted,
        'latest', not exists (
          select 1 from public.file_versions n where n.file_id = c.file_id and n.version > c.version
        ),
        'previous', case when prior.file_id is not null and not prior.deleted then
          jsonb_build_object('path', prior.path, 'content', prior.content) end
      ) order by c.path)
      from public.file_versions c
      left join lateral (
        select x.file_id, x.path, x.content, x.deleted from public.file_versions x
        where x.file_id = c.file_id and x.version < c.version
        order by x.version desc limit 1
      ) prior on true
      where c.project_id = p.id and c.version = v.version and c.agent_client_id = v.agent_client_id
        and c.path in (left(v.path, -3) || '.excalidraw', v.path || '.json')
    ), '[]'::jsonb))
  else '{}'::jsonb end;
end;
$$;

revoke all on function private.get_agent_change(uuid, uuid, bigint, boolean) from public, anon;
grant execute on function private.get_agent_change(uuid, uuid, bigint, boolean) to authenticated;

create function public.get_agent_change(project_id uuid, file_id uuid, version bigint, previous_only boolean default false)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.get_agent_change(project_id, file_id, version, previous_only)
$$;

revoke all on function public.get_agent_change(uuid, uuid, bigint, boolean) from public, anon;
grant execute on function public.get_agent_change(uuid, uuid, bigint, boolean) to authenticated;

-- How many file versions agents saved in a project are new to the caller
-- (above their marker), up to 100, for the count on the project's Agent
-- changes button, leaving out a D2 diagram's generated files as the list
-- does. Anyone who can read the project.
create function private.count_agent_changes(project_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  p public.projects := private.agent_changes_project(count_agent_changes.project_id);
  seen bigint := private.agent_changes_seen_version(p.id);
begin
  return (
    select count(*)::integer from (
      select 1 from public.file_versions v
      where v.project_id = p.id
        and v.agent_client_id is not null
        and v.version > seen
        and not private.is_d2_generated(p.id, v.path, v.version)
      limit 100
    ) n
  );
end;
$$;

revoke all on function private.count_agent_changes(uuid) from public, anon;
grant execute on function private.count_agent_changes(uuid) to authenticated;

create function public.count_agent_changes(project_id uuid)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select private.count_agent_changes(project_id)
$$;

revoke all on function public.count_agent_changes(uuid) from public, anon;
grant execute on function public.count_agent_changes(uuid) to authenticated;

-- The caller has looked at a project's agent changes up to `version` (a
-- project revision, at most the current one). The marker only moves
-- forward, so an older window cannot move it back. Only a signed-in person
-- marks what they have seen, never an agent for them. It is the person's own
-- state, so the project's revision does not change.
create function private.mark_agent_changes_seen(project_id uuid, version bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  p public.projects;
  marked bigint;
begin
  if private.is_oauth_client() then
    raise exception 'Only a signed-in person can mark agent changes seen' using errcode = '42501';
  end if;
  if mark_agent_changes_seen.version is null or mark_agent_changes_seen.version < 0 then
    raise exception 'A version is required' using errcode = '22023';
  end if;
  p := private.agent_changes_project(mark_agent_changes_seen.project_id);
  insert into public.agent_changes_seen as s (project_id, user_id, seen_version)
  values (p.id, uid, least(mark_agent_changes_seen.version, p.revision))
  on conflict on constraint agent_changes_seen_pkey do update
    set seen_version = greatest(s.seen_version, excluded.seen_version), seen_at = now()
  returning s.seen_version into marked;
  return jsonb_build_object('project_id', p.id, 'seen', marked);
end;
$$;

revoke all on function private.mark_agent_changes_seen(uuid, bigint) from public, anon;
grant execute on function private.mark_agent_changes_seen(uuid, bigint) to authenticated;

create function public.mark_agent_changes_seen(project_id uuid, version bigint)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.mark_agent_changes_seen(project_id, version)
$$;

revoke all on function public.mark_agent_changes_seen(uuid, bigint) from public, anon;
grant execute on function public.mark_agent_changes_seen(uuid, bigint) to authenticated;
