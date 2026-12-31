SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.record_email_invitation (
  inviter_id  uuid,
  project_id  uuid,
  member_id   uuid,
  member_role text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects;
begin
  select * into p from public.projects where id = record_email_invitation.project_id for update;
  if p.id is null or p.owner_id is distinct from record_email_invitation.inviter_id then
    raise exception 'Only the project owner can change sharing' using errcode = '42501';
  end if;
  if record_email_invitation.member_id is null or record_email_invitation.member_id = p.owner_id then
    raise exception 'Invalid member' using errcode = '22023';
  end if;
  if record_email_invitation.member_role is null
    or record_email_invitation.member_role not in ('viewer', 'commenter', 'editor') then
    raise exception 'Role must be viewer, commenter or editor' using errcode = '22023';
  end if;

  insert into public.project_members (project_id, user_id, role)
  values (p.id, record_email_invitation.member_id, record_email_invitation.member_role)
  on conflict on constraint project_members_pkey do nothing;
  if not found then
    raise exception 'Already a member or invited. Change their role in Project access.' using errcode = 'PT409';
  end if;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id;

  return jsonb_build_object(
    'project_id', p.id,
    'member_id', record_email_invitation.member_id,
    'role', record_email_invitation.member_role
  );
end;
$function$;
