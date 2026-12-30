SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.get_agent_change (
  project_id    uuid,
  file_id       uuid,
  version       bigint,
  previous_only boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.is_d2_generated (
  project_id uuid,
  path       text,
  version    bigint
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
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
$function$;
