SET local check_function_bodies = off;

DROP INDEX "public"."project_categories_active_name_idx";

DROP FUNCTION "private"."create_project_category"(uuid, text);

DROP FUNCTION "private"."set_project_category_archived"(uuid, boolean);

DROP FUNCTION "public"."create_project_category"(uuid, text);

DROP FUNCTION "public"."set_project_category_archived"(uuid, boolean);

ALTER TABLE "public"."project_categories"
  ADD COLUMN "parent_id" uuid;

CREATE OR REPLACE FUNCTION private.check_project_category_place (
  parent_id uuid,
  moving    uuid
)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  parent public.project_categories;
  path uuid[];
  levels integer := 1;
  maximum integer;
begin
  if check_project_category_place.parent_id is null then return; end if;
  select * into parent from public.project_categories c
  where c.id = check_project_category_place.parent_id and c.owner_id = uid;
  if not found then
    raise exception 'The category to put this in is unavailable.' using errcode = '42501';
  end if;
  path := private.project_category_path(parent.id);
  if check_project_category_place.moving = any(path) then
    raise exception 'A category cannot go inside itself or a category inside it.' using errcode = '22023';
  end if;
  if parent.archived_at is not null then
    raise exception 'The category to put this in is archived. Restore it first.' using errcode = '55000';
  end if;
  if check_project_category_place.moving is not null then
    select max(i.level) into levels from private.project_category_contents(check_project_category_place.moving) i;
  end if;
  select l.max_count into maximum from private.limits() l where l.name = 'project_category_levels';
  if cardinality(path) + levels > maximum then
    raise exception 'Categories can be at most % levels deep. Choose a place closer to the top.', maximum
      using errcode = 'PT429', detail = 'project_category_levels';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.check_project_category_reachable (
  c public.project_categories
)
  RETURNS void
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $function$
declare
  path uuid[] := private.project_category_path(c.parent_id);
  holder text;
begin
  select p.name into holder from public.project_categories p
  where p.id = any(path) and p.archived_at is not null
  order by array_position(path, p.id) limit 1;
  if found then
    raise exception 'This category is inside %, which is archived. Restore that category first.', holder using errcode = '55000';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.create_project_category (
  category_id uuid,
  name        text,
  parent_id   uuid DEFAULT NULL::uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  cleaned text := private.project_category_name(create_project_category.name);
  c public.project_categories;
begin
  if create_project_category.category_id is null then
    raise exception 'Category id required' using errcode = '22023';
  end if;
  perform private.check_limit('category_changes_per_minute');
  select * into c from public.project_categories where id = create_project_category.category_id;
  if found then
    if c.owner_id is distinct from uid then
      raise exception 'Category unavailable' using errcode = '42501';
    end if;
    return private.project_category_summary(c);
  end if;
  perform private.check_project_category_place(create_project_category.parent_id, null);
  begin
    insert into public.project_categories (id, owner_id, parent_id, name)
    values (create_project_category.category_id, uid, create_project_category.parent_id, cleaned)
    on conflict (id) do nothing;
  exception when unique_violation then
    raise exception 'A category with that name already exists. Choose a different name.' using errcode = '23505';
  end;
  select * into c from public.project_categories where id = create_project_category.category_id;
  if c.owner_id is distinct from uid then
    raise exception 'Category unavailable' using errcode = '42501';
  end if;
  perform private.check_project_category_counts();
  return private.project_category_summary(c);
end;
$function$;

CREATE OR REPLACE FUNCTION private.limits()
  RETURNS TABLE (
    name          text,
    max_count     integer,
    window_length interval,
    what          text
  )
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  values
    ('projects_per_day', 100, interval '1 day', 'new projects a day'),
    ('projects', 1000, null, 'projects'),
    ('project_categories', 1000, null, 'categories, including archived categories'),
    ('projects_per_category', 10000, null, 'projects in a category'),
    ('active_project_categories', 128, null, 'active categories'),
    ('project_category_levels', 5, null, 'levels of categories'),
    ('category_changes_per_minute', 300, interval '1 minute', 'category changes a minute'),
    ('saves_per_minute', 300, interval '1 minute', 'saves a minute'),
    ('image_uploads_per_minute', 30, interval '1 minute', 'image uploads a minute'),
    ('searches_per_minute', 120, interval '1 minute', 'searches a minute'),
    ('tool_calls_per_minute', 300, interval '1 minute', 'agent tool calls a minute'),
    ('invitations_per_day', 50, interval '1 day', 'invitations a day'),
    ('comment_writes_per_minute', 120, interval '1 minute', 'comment changes a minute'),
    ('account_deletions_per_day', 5, interval '1 day', 'account deletion attempts a day')
$function$;

CREATE OR REPLACE FUNCTION private.move_project_category (
  category_id uuid,
  parent_id   uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  c public.project_categories;
begin
  perform private.check_limit('category_changes_per_minute');
  select * into c from public.project_categories
  where id = move_project_category.category_id and owner_id = uid for update;
  if not found then raise exception 'Category unavailable' using errcode = '42501'; end if;
  if c.parent_id is distinct from move_project_category.parent_id then
    if c.archived_at is not null then raise exception 'Category is archived' using errcode = '55000'; end if;
    perform private.check_project_category_place(move_project_category.parent_id, c.id);
    begin
      update public.project_categories set parent_id = move_project_category.parent_id, revision = revision + 1, updated_at = now()
      where id = c.id returning * into c;
    exception when unique_violation then
      raise exception 'A category with that name is already there. Rename one of them first.' using errcode = '23505';
    end;
  end if;
  return private.project_category_summary(c);
end;
$function$;

CREATE OR REPLACE FUNCTION private.project_category_contents (
  category_id uuid
)
  RETURNS TABLE (
    id    uuid,
    level integer
  )
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  with recursive inside as (
    select c.id, 1 as level from public.project_categories c
    where c.id = project_category_contents.category_id
    union all
    select c.id, i.level + 1 from inside i
    join public.project_categories c on c.parent_id = i.id
    where i.level < 100
  )
  select i.id, i.level from inside i
$function$;

CREATE OR REPLACE FUNCTION private.project_category_path (
  category_id uuid
)
  RETURNS uuid[]
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  with recursive up as (
    select c.id, c.parent_id, 1 as step from public.project_categories c
    where c.id = project_category_path.category_id
    union all
    select c.id, c.parent_id, up.step + 1 from up
    join public.project_categories c on c.id = up.parent_id
    where up.step < 100
  )
  select coalesce(array_agg(up.id order by up.step desc), '{}'::uuid[]) from up
$function$;

CREATE OR REPLACE FUNCTION private.project_category_summary (
  c public.project_categories
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select jsonb_build_object(
    'id', c.id,
    'parent_id', c.parent_id,
    'name', c.name,
    'archived_at', c.archived_at,
    'updated_at', c.updated_at,
    'revision', c.revision,
    'project_ids', coalesce((
      select jsonb_agg(m.project_id order by m.project_id)
      from public.project_category_memberships m
      where m.category_id = c.id and m.removed_at is null
        and c.owner_id = (select auth.uid())
        and m.project_id in (select private.readable_project_ids())
    ), '[]'::jsonb)
  )
$function$;

CREATE OR REPLACE FUNCTION private.rename_project_category (
  category_id uuid,
  name        text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  cleaned text := private.project_category_name(rename_project_category.name);
  c public.project_categories;
begin
  perform private.check_limit('category_changes_per_minute');
  select * into c from public.project_categories
  where id = rename_project_category.category_id and owner_id = uid for update;
  if not found then raise exception 'Category unavailable' using errcode = '42501'; end if;
  if c.name is distinct from cleaned then
    perform private.check_project_category_reachable(c);
    begin
      update public.project_categories set name = cleaned, revision = revision + 1, updated_at = now()
      where id = c.id returning * into c;
    exception when unique_violation then
      raise exception 'A category with that name already exists. Choose a different name.' using errcode = '23505';
    end;
  end if;
  return private.project_category_summary(c);
end;
$function$;

CREATE OR REPLACE FUNCTION private.set_project_category_archived (
  category_id   uuid,
  archived      boolean,
  with_contents boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  c public.project_categories;
  stamp timestamptz;
begin
  if set_project_category_archived.archived is null then
    raise exception 'Archived must be true or false' using errcode = '22023';
  end if;
  perform private.check_limit('category_changes_per_minute');
  select * into c from public.project_categories
  where id = set_project_category_archived.category_id and owner_id = uid for update;
  if not found then raise exception 'Category unavailable' using errcode = '42501'; end if;
  if (c.archived_at is not null) is distinct from set_project_category_archived.archived then
    if set_project_category_archived.archived then
      stamp := clock_timestamp();
    else
      perform private.check_project_category_reachable(c);
    end if;
    begin
      update public.project_categories p
      set archived_at = stamp, revision = p.revision + 1, updated_at = now()
      where p.id in (select i.id from private.project_category_contents(c.id) i)
        and p.archived_at is not distinct from c.archived_at
        and (p.id = c.id or set_project_category_archived.archived or set_project_category_archived.with_contents);
    exception when unique_violation then
      raise exception 'A category with that name already exists. Rename this category before restoring it.' using errcode = '23505';
    end;
    select * into c from public.project_categories where id = c.id;
    perform private.check_project_category_counts();
  end if;
  return private.project_category_summary(c);
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_project_category (
  category_id uuid,
  name        text,
  parent_id   uuid DEFAULT NULL::uuid
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.create_project_category(category_id, name, parent_id) $function$;

REVOKE ALL ON FUNCTION "public"."create_project_category"(uuid, text, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.move_project_category (
  category_id uuid,
  parent_id   uuid
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.move_project_category(category_id, parent_id) $function$;

REVOKE ALL ON FUNCTION "public"."move_project_category"(uuid, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.set_project_category_archived (
  category_id   uuid,
  archived      boolean,
  with_contents boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.set_project_category_archived(category_id, archived, with_contents) $function$;

REVOKE ALL ON FUNCTION "public"."set_project_category_archived"(uuid, boolean, boolean) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "public"."project_categories"
  ADD CONSTRAINT "project_categories_id_owner_id_key" UNIQUE (id, owner_id);

ALTER TABLE "public"."project_categories"
  ADD CONSTRAINT "project_categories_parent_id_fkey" FOREIGN KEY (parent_id, owner_id) REFERENCES public.project_categories(id, owner_id);

ALTER TABLE "public"."project_categories"
  ADD CONSTRAINT "project_categories_parent_not_itself" CHECK ((parent_id <> id));

CREATE UNIQUE INDEX project_categories_active_sibling_name_idx ON public.project_categories USING btree (owner_id, parent_id, lower(name)) NULLS NOT DISTINCT
  WHERE (archived_at IS NULL);

CREATE INDEX project_categories_parent_id_idx ON public.project_categories USING btree (parent_id, owner_id);

REVOKE ALL ON FUNCTION "private"."check_project_category_place"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."check_project_category_place"(uuid, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "private"."check_project_category_reachable"(public.project_categories) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."check_project_category_reachable"(public.project_categories) TO "postgres";

REVOKE ALL ON FUNCTION "private"."create_project_category"(uuid, text, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."create_project_category"(uuid, text, uuid) TO "authenticated", "postgres";

REVOKE ALL ON FUNCTION "private"."move_project_category"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."move_project_category"(uuid, uuid) TO "authenticated", "postgres";

REVOKE ALL ON FUNCTION "private"."project_category_contents"(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."project_category_contents"(uuid) TO "postgres";

REVOKE ALL ON FUNCTION "private"."project_category_path"(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."project_category_path"(uuid) TO "postgres";

REVOKE ALL ON FUNCTION "private"."set_project_category_archived"(uuid, boolean, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."set_project_category_archived"(uuid, boolean, boolean) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."create_project_category"(uuid, text, uuid) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."move_project_category"(uuid, uuid) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_project_category_archived"(uuid, boolean, boolean) TO "authenticated", "postgres";
