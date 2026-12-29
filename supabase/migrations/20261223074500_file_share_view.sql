SET local check_function_bodies = off;

DROP FUNCTION "private"."set_file_share"(uuid, uuid, boolean, boolean);

DROP FUNCTION "public"."set_file_share"(uuid, uuid, boolean, boolean);

ALTER TABLE "private"."file_shares"
  ADD COLUMN "view" jsonb;

CREATE OR REPLACE FUNCTION private.file_share_context (
  token text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare s private.file_shares := private.active_file_share(token); f public.project_files; p public.projects;
begin
  select * into f from public.project_files where id = s.file_id and project_id = s.project_id;
  select * into p from public.projects where id = s.project_id;
  return jsonb_build_object('id', s.id, 'project_id', s.project_id, 'file_id', f.id, 'path', f.path,
    'content', f.content, 'kind', f.kind, 'asset_id', f.asset_id, 'asset', private.file_share_asset(f.project_id, f.asset_id),
    'version', f.version, 'revision', p.revision, 'archived', p.archived_at is not null, 'view', s.view);
end;
$function$;

CREATE OR REPLACE FUNCTION private.file_share_owner_json (
  s private.file_shares
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select jsonb_build_object('id', s.id, 'file_id', s.file_id,
    'path', (select f.path from public.project_files f where f.id = s.file_id and f.project_id = s.project_id),
    'token', s.token, 'created_at', s.created_at, 'revoked_at', s.revoked_at, 'view', s.view)
$function$;

CREATE OR REPLACE FUNCTION private.is_valid_file_share_view (
  view jsonb
)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  select case when jsonb_typeof(view) is distinct from 'object' then false else
    view - array['width', 'textSize', 'wideMedia', 'wideTables', 'wideCode', 'fullHeightDrawings'] = '{}'::jsonb
    and coalesce(view -> 'width' in ('"standard"'::jsonb, '"wide"'::jsonb, '"full"'::jsonb), true)
    and coalesce(view -> 'textSize' in ('"default"'::jsonb, '"large"'::jsonb, '"larger"'::jsonb), true)
    and not exists (select 1 from jsonb_each(view - array['width', 'textSize']) setting
      where jsonb_typeof(setting.value) <> 'boolean')
  end
$function$;

CREATE OR REPLACE FUNCTION private.set_file_share (
  project_id   uuid,
  file_id      uuid,
  enabled      boolean,
  replace_link boolean DEFAULT false,
  view         jsonb   DEFAULT NULL::jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare uid uuid := private.file_share_person(); p public.projects; s private.file_shares; changed boolean := false;
begin
  if enabled is null or replace_link is null then
    raise exception 'Choose whether to enable the link' using errcode = '22023';
  end if;
  if set_file_share.view is not null and not private.is_valid_file_share_view(set_file_share.view) then
    raise exception 'A file link keeps only the app''s Reading settings' using errcode = '22023';
  end if;
  perform private.count_use(uid, 'file_share_changes_per_minute', 60, interval '1 minute', 'file share changes a minute');
  select * into p from public.projects where id = set_file_share.project_id for update;
  if p.id is null or p.owner_id <> uid
    or not exists (select 1 from public.project_files f where f.id = set_file_share.file_id and f.project_id = p.id) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  select * into s from private.file_shares fs
  where fs.project_id = p.id and fs.file_id = set_file_share.file_id and fs.revoked_at is null for update;
  if enabled and (s.id is null or replace_link) then
    changed := true;
    if (select count(*) from private.file_shares fs where fs.project_id = p.id) >= 1000 then
      raise exception 'A project can have at most 1000 file links' using errcode = '54000';
    end if;
    if s.id is not null then
      update private.file_shares fs set revoked_at = clock_timestamp() where fs.id = s.id;
    end if;
    insert into private.file_shares(project_id, file_id, token, created_at, view)
      values(p.id, set_file_share.file_id, encode(extensions.gen_random_bytes(32), 'hex'), clock_timestamp(), coalesce(set_file_share.view, s.view)) returning * into s;
  elsif not enabled and s.id is not null then
    changed := true;
    update private.file_shares fs set revoked_at = clock_timestamp() where fs.id = s.id returning * into s;
  elsif s.id is null then
    select * into s from private.file_shares fs where fs.project_id = p.id and fs.file_id = set_file_share.file_id
      order by fs.created_at desc, fs.id desc limit 1;
  end if;
  if changed then update public.projects set revision = revision + 1, updated_at = now() where id = p.id; end if;
  return case when s.id is null then null else private.file_share_owner_json(s) end;
end;
$function$;

CREATE OR REPLACE FUNCTION private.set_file_share_view (
  project_id uuid,
  file_id    uuid,
  view       jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare uid uuid := private.file_share_person(); p public.projects; s private.file_shares;
begin
  if not private.is_valid_file_share_view(set_file_share_view.view) then
    raise exception 'A file link keeps only the app''s Reading settings' using errcode = '22023';
  end if;
  perform private.count_use(uid, 'file_share_changes_per_minute', 60, interval '1 minute', 'file share changes a minute');
  select * into p from public.projects where id = set_file_share_view.project_id for update;
  if p.id is null or p.owner_id <> uid
    or not exists (select 1 from public.project_files f where f.id = set_file_share_view.file_id and f.project_id = p.id) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  update private.file_shares fs set view = set_file_share_view.view
  where fs.project_id = p.id and fs.file_id = set_file_share_view.file_id and fs.revoked_at is null
  returning * into s;
  if s.id is null then
    raise exception 'This link is off. Enable it to choose how it opens.' using errcode = '22023';
  end if;
  return private.file_share_owner_json(s);
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_file_share (
  project_id   uuid,
  file_id      uuid,
  enabled      boolean,
  replace_link boolean DEFAULT false,
  view         jsonb   DEFAULT NULL::jsonb
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.set_file_share(project_id, file_id, enabled, replace_link, view) $function$;

REVOKE ALL ON FUNCTION "public"."set_file_share"(uuid, uuid, boolean, boolean, jsonb) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.set_file_share_view (
  project_id uuid,
  file_id    uuid,
  view       jsonb
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.set_file_share_view(project_id, file_id, view) $function$;

REVOKE ALL ON FUNCTION "public"."set_file_share_view"(uuid, uuid, jsonb) FROM PUBLIC, "anon", "service_role";

REVOKE ALL ON FUNCTION "private"."is_valid_file_share_view"(jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."is_valid_file_share_view"(jsonb) TO "postgres";

REVOKE ALL ON FUNCTION "private"."set_file_share"(uuid, uuid, boolean, boolean, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."set_file_share"(uuid, uuid, boolean, boolean, jsonb) TO "authenticated", "postgres";

REVOKE ALL ON FUNCTION "private"."set_file_share_view"(uuid, uuid, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."set_file_share_view"(uuid, uuid, jsonb) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_file_share"(uuid, uuid, boolean, boolean, jsonb) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_file_share_view"(uuid, uuid, jsonb) TO "authenticated", "postgres";

ALTER TABLE "private"."file_shares"
  ADD CONSTRAINT "file_shares_view_valid" CHECK (((view IS NULL) OR private.is_valid_file_share_view(view)));
