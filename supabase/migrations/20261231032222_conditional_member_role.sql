SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.change_member_role (
  project_id    uuid,
  member_id     uuid,
  previous_role text,
  invited_at    timestamp with time zone,
  member_role   text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  p public.projects;
begin
  select * into p from public.projects where id = change_member_role.project_id for update;
  if p.id is null or p.owner_id <> uid then
    raise exception 'Only the project owner can change sharing' using errcode = '42501';
  end if;
  if member_role is null or member_role not in ('viewer', 'commenter', 'editor') or member_role = previous_role then
    raise exception 'Choose a different role' using errcode = '22023';
  end if;

  update public.project_members m set role = member_role
  where m.project_id = p.id and m.user_id = member_id
    and m.role = previous_role and m.created_at = invited_at;
  if not found then
    raise exception 'Access has changed. Check the current role before changing it.' using errcode = 'PT409';
  end if;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id;
  return jsonb_build_object('project_id', p.id, 'member_id', member_id, 'role', member_role);
end;
$function$;

CREATE OR REPLACE FUNCTION public.change_member_role (
  project_id    uuid,
  member_id     uuid,
  previous_role text,
  invited_at    timestamp with time zone,
  member_role   text
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.change_member_role(project_id, member_id, previous_role, invited_at, member_role)
$function$;

REVOKE ALL ON FUNCTION "public"."change_member_role"(uuid, uuid, text, timestamp WITH time zone, text) FROM PUBLIC, "anon", "service_role";

REVOKE ALL ON FUNCTION "private"."change_member_role"(uuid, uuid, text, timestamp WITH time zone, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."change_member_role"(uuid, uuid, text, timestamp WITH time zone, text) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."change_member_role"(uuid, uuid, text, timestamp WITH time zone, text) TO "authenticated", "postgres";
