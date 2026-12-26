SET local check_function_bodies = off;

CREATE TABLE "private"."live_note_presence" (
  "file_id"         uuid                     NOT NULL,
  "actor_id"        uuid                     NOT NULL,
  "peer_id"         uuid                     NOT NULL,
  "session_id"      uuid                     NOT NULL,
  "agent_client_id" text,
  "editing_until"   timestamp with time zone NOT NULL,
  "expires_at"      timestamp with time zone NOT NULL,
  CONSTRAINT "live_note_presence_pkey" PRIMARY KEY (file_id, actor_id, peer_id)
);

ALTER TABLE "private"."live_note_presence"
  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.read_live_note (
  project_id     uuid,
  file_id        uuid,
  since_sequence bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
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
$function$;

CREATE OR REPLACE FUNCTION public.read_live_note_presence (
  project_id uuid,
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare result jsonb;
begin
  perform private.require_user();
  if private.project_role(read_live_note_presence.project_id) is null or not exists (
    select 1 from public.project_files f where f.id = read_live_note_presence.file_id and f.project_id = read_live_note_presence.project_id
  ) then raise exception 'Project unavailable' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'peer_id', p.peer_id, 'actor_id', p.actor_id,
    'name', case when p.agent_client_id is null then private.person_name(u.raw_user_meta_data, 'Member')
      else coalesce(private.agent_name(p.agent_client_id), 'Agent') end,
    'via_agent', p.agent_client_id is not null,
    'editing', p.editing_until > now() and project.archived_at is null,
    'editing_until', p.editing_until, 'expires_at', p.expires_at
  ) order by p.actor_id, p.peer_id), '[]'::jsonb) into result
  from private.live_note_presence p
  join auth.users u on u.id = p.actor_id
  join private.live_notes n on n.file_id = p.file_id and n.session_id = p.session_id and n.active
  join public.projects project on project.id = n.project_id
  where p.file_id = read_live_note_presence.file_id and p.expires_at > now()
    and (project.owner_id = p.actor_id or exists (
      select 1 from public.project_members m where m.project_id = project.id and m.user_id = p.actor_id and m.accepted_at is not null
    ));
  return result;
end;
$function$;

REVOKE ALL ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.touch_live_note_presence (
  project_id uuid,
  file_id    uuid,
  session_id uuid,
  peer_id    uuid,
  activity   text DEFAULT 'viewing'::text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare previous private.live_note_presence; user_id uuid; role text; was_editing boolean;
begin
  user_id := private.require_user();
  role := private.project_role(touch_live_note_presence.project_id);
  if role is null or not exists (
    select 1 from private.live_notes n where n.file_id = touch_live_note_presence.file_id
      and n.project_id = touch_live_note_presence.project_id and n.session_id = touch_live_note_presence.session_id and n.active
  ) then raise exception 'Project unavailable' using errcode = '42501'; end if;
  if activity not in ('viewing', 'editing', 'left') or peer_id is null then
    raise exception 'Invalid document activity' using errcode = '22023';
  end if;
  if activity = 'editing' then perform private.live_editor(touch_live_note_presence.project_id, user_id); end if;
  perform private.count_use(user_id, 'live_presence', 360, interval '1 minute', 'document activity updates a minute');
  select * into previous from private.live_note_presence p where p.file_id = touch_live_note_presence.file_id
    and p.actor_id = user_id and p.peer_id = touch_live_note_presence.peer_id;
  was_editing := coalesce(previous.editing_until > now(), false);
  delete from private.live_note_presence p where p.file_id = touch_live_note_presence.file_id and p.expires_at <= now();
  if activity = 'left' then
    delete from private.live_note_presence p where p.file_id = touch_live_note_presence.file_id
      and p.actor_id = user_id and p.peer_id = touch_live_note_presence.peer_id;
  else
    insert into private.live_note_presence(file_id, actor_id, peer_id, session_id, agent_client_id, editing_until, expires_at)
    values (touch_live_note_presence.file_id, user_id, touch_live_note_presence.peer_id, touch_live_note_presence.session_id,
      nullif(auth.jwt() ->> 'client_id', ''), case when activity = 'editing' then now() + interval '8 seconds' else now() end,
      now() + interval '45 seconds')
    on conflict on constraint live_note_presence_pkey do update set
      session_id = excluded.session_id, agent_client_id = excluded.agent_client_id,
      editing_until = excluded.editing_until, expires_at = excluded.expires_at;
  end if;
  if previous.peer_id is null or previous.expires_at <= now() or was_editing <> (activity = 'editing') or activity = 'left' then
    perform realtime.send('{}'::jsonb, 'presence', 'live:' || touch_live_note_presence.file_id::text, true);
  end if;
  return public.read_live_note_presence(touch_live_note_presence.project_id, touch_live_note_presence.file_id);
end;
$function$;

REVOKE ALL ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, uuid, text) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "private"."live_note_presence"
  ADD CONSTRAINT "live_note_presence_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE "private"."live_note_presence"
  ADD CONSTRAINT "live_note_presence_file_id_fkey" FOREIGN KEY (file_id) REFERENCES public.project_files(id) ON DELETE CASCADE;

CREATE INDEX live_note_presence_actor_idx ON private.live_note_presence USING btree (actor_id);

CREATE POLICY "Service reads live activity" ON "private"."live_note_presence"
  FOR SELECT
  TO "service_role"
  USING (true);

GRANT EXECUTE ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, uuid, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, uuid, text) TO "postgres";

GRANT SELECT ON TABLE "private"."live_note_presence" TO "service_role";
