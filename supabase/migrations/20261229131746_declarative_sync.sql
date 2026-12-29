SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.read_live_note_presence (
  project_id uuid,
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects;
  peers jsonb;
begin
  perform private.require_user();
  select project.* into p
  from public.projects project
  join public.project_files f on f.project_id = project.id
  where project.id = read_live_note_presence.project_id and f.id = read_live_note_presence.file_id;
  if p.id is null or private.project_role(p.id) is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'peer_id', l.peer_id,
    'actor_id', l.actor_id,
    -- Presence carries a display name only. Project members resolve unnamed peers through list_members.
    'name', private.person_name(u.raw_user_meta_data, 'Member'),
    'via_agent', l.agent_client_id is not null,
    'agent_name', private.agent_name(l.agent_client_id),
    'editing', l.editing_until > now() and p.archived_at is null,
    'editing_until', l.editing_until,
    'expires_at', l.expires_at
  ) order by l.actor_id, l.peer_id), '[]'::jsonb) into peers
  from private.live_note_presence l
  join auth.users u on u.id = l.actor_id
  where l.file_id = read_live_note_presence.file_id and l.expires_at > now()
    and (p.owner_id = l.actor_id or exists (
      select 1 from public.project_members m
      where m.project_id = p.id and m.user_id = l.actor_id and m.accepted_at is not null
    ));
  return peers;
end;
$function$;
