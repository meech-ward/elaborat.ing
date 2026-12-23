-- Presence carries activity only, never draft content. Expiring leases avoid
-- leaving a closed tab or interrupted agent marked as actively editing.
create table private.live_note_presence (
  file_id uuid not null references public.project_files(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  peer_id uuid not null,
  session_id uuid not null,
  agent_client_id text,
  editing_until timestamptz not null,
  expires_at timestamptz not null,
  primary key (file_id, actor_id, peer_id)
);
create index live_note_presence_actor_idx on private.live_note_presence(actor_id);
alter table private.live_note_presence enable row level security;
revoke all on private.live_note_presence from public, anon, authenticated;
grant select on private.live_note_presence to service_role;
create policy "Service reads live activity" on private.live_note_presence for select to service_role using (true);

create function public.read_live_note_presence(project_id uuid, file_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
$$;
revoke all on function public.read_live_note_presence(uuid, uuid) from public, anon;
grant execute on function public.read_live_note_presence(uuid, uuid) to authenticated;

create function public.touch_live_note_presence(project_id uuid, file_id uuid, session_id uuid, peer_id uuid,
  activity text default 'viewing')
returns jsonb language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function public.touch_live_note_presence(uuid, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.touch_live_note_presence(uuid, uuid, uuid, uuid, text) to authenticated;
