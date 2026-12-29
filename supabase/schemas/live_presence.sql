-- Who has a note open and who is typing in it: activity only, never text.
-- Leases end by themselves, so a closed tab or a stopped agent goes away.
create table private.live_note_presence (
  file_id uuid not null references public.project_files(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  peer_id uuid not null,
  agent_client_id text,
  editing_until timestamptz not null,
  expires_at timestamptz not null,
  primary key (file_id, actor_id, peer_id)
);
create index live_note_presence_actor_idx on private.live_note_presence(actor_id);
create index live_note_presence_expires_idx on private.live_note_presence(expires_at);
alter table private.live_note_presence enable row level security;
revoke all on private.live_note_presence from public, anon, authenticated, service_role;
create policy "Presence is available only through checked functions"
  on private.live_note_presence for all to anon, authenticated using (false) with check (false);

create function private.read_live_note_presence(project_id uuid, file_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
$$;
revoke all on function private.read_live_note_presence(uuid, uuid) from public, anon;
grant execute on function private.read_live_note_presence(uuid, uuid) to authenticated;

create function public.read_live_note_presence(project_id uuid, file_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select private.read_live_note_presence(project_id, file_id)
$$;
revoke all on function public.read_live_note_presence(uuid, uuid) from public, anon;
grant execute on function public.read_live_note_presence(uuid, uuid) to authenticated;

-- Say that the caller has a note open, is typing in it, or left. Only people
-- say so; an agent shows by what it saves (show_agent_activity).
create function private.touch_live_note_presence(project_id uuid, file_id uuid, peer_id uuid, activity text default 'viewing')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  caller_role text := private.project_role(touch_live_note_presence.project_id);
  previous private.live_note_presence;
  editing boolean := touch_live_note_presence.activity = 'editing';
begin
  if caller_role is null or not exists (
    select 1 from public.project_files f
    where f.id = touch_live_note_presence.file_id and f.project_id = touch_live_note_presence.project_id
  ) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  if private.is_oauth_client() then
    raise exception 'Agents show as editing when they save' using errcode = '42501';
  end if;
  if coalesce(touch_live_note_presence.activity, '') not in ('viewing', 'editing', 'left') or touch_live_note_presence.peer_id is null then
    raise exception 'Invalid document activity' using errcode = '22023';
  end if;
  if editing and caller_role not in ('owner', 'editor') then
    raise exception 'Changing this project needs editor access' using errcode = '42501';
  end if;
  perform private.check_limit('live_presence_per_minute');
  select * into previous from private.live_note_presence l
  where l.file_id = touch_live_note_presence.file_id and l.actor_id = uid and l.peer_id = touch_live_note_presence.peer_id;
  if touch_live_note_presence.activity = 'left' then
    delete from private.live_note_presence l
    where l.file_id = touch_live_note_presence.file_id and l.actor_id = uid and l.peer_id = touch_live_note_presence.peer_id;
  else
    begin
      insert into private.live_note_presence (file_id, actor_id, peer_id, editing_until, expires_at)
      values (touch_live_note_presence.file_id, uid, touch_live_note_presence.peer_id,
        case when editing then now() + interval '8 seconds' else now() end, now() + interval '45 seconds')
      on conflict on constraint live_note_presence_pkey do update
        set agent_client_id = null, editing_until = excluded.editing_until, expires_at = excluded.expires_at;
    exception when foreign_key_violation then
      -- Someone deleted the note since the check above.
      raise exception 'File unavailable' using errcode = '42501';
    end;
    -- A person's 20 newest open copies of a note count; older ones make room.
    delete from private.live_note_presence l
    where l.file_id = touch_live_note_presence.file_id and l.actor_id = uid and l.peer_id in (
      select o.peer_id from private.live_note_presence o
      where o.file_id = touch_live_note_presence.file_id and o.actor_id = uid
      order by o.expires_at desc, o.peer_id
      offset 20
    );
  end if;
  if previous.peer_id is null or previous.expires_at <= now() or (previous.editing_until > now()) <> editing
    or touch_live_note_presence.activity = 'left' then
    perform realtime.send('{}'::jsonb, 'presence', 'live:' || touch_live_note_presence.file_id::text, true);
  end if;
  return private.read_live_note_presence(touch_live_note_presence.project_id, touch_live_note_presence.file_id);
end;
$$;
revoke all on function private.touch_live_note_presence(uuid, uuid, uuid, text) from public, anon;
grant execute on function private.touch_live_note_presence(uuid, uuid, uuid, text) to authenticated;

create function public.touch_live_note_presence(project_id uuid, file_id uuid, peer_id uuid, activity text default 'viewing')
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select private.touch_live_note_presence(project_id, file_id, peer_id, activity)
$$;
revoke all on function public.touch_live_note_presence(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.touch_live_note_presence(uuid, uuid, uuid, text) to authenticated;

-- An agent that saves a note shows as editing it for a moment, to the people who
-- have it open. The database adds this itself, from the agent's token.
create function private.show_agent_activity(file_ids uuid[], user_id uuid, agent_client_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- One steady id per agent, in the form of a version 4 UUID.
  peer uuid := overlay(overlay(md5(show_agent_activity.agent_client_id) placing '4' from 13 for 1) placing '8' from 17 for 1)::uuid;
  shown uuid;
begin
  for shown in
    insert into private.live_note_presence as l (file_id, actor_id, peer_id, agent_client_id, editing_until, expires_at)
    select changed.id, show_agent_activity.user_id, peer, show_agent_activity.agent_client_id,
      now() + interval '8 seconds', now() + interval '45 seconds'
    from unnest(show_agent_activity.file_ids) as changed(id)
    where exists (select 1 from private.live_note_presence o where o.file_id = changed.id and o.expires_at > now() and o.agent_client_id is null)
    on conflict on constraint live_note_presence_pkey do update
      set editing_until = excluded.editing_until, expires_at = excluded.expires_at
    returning l.file_id
  loop
    perform realtime.send('{}'::jsonb, 'presence', 'live:' || shown::text, true);
  end loop;
end;
$$;
revoke all on function private.show_agent_activity(uuid[], uuid, text) from public, anon, authenticated;
