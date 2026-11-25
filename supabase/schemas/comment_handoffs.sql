-- Per-person requests never change the reviewer's words. These private
-- tables have no Data API grants; checked functions return only authorized
-- projections. Both thread references have real foreign keys.
create table private.comment_agent_asks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  project_thread_id uuid references public.comment_threads(id) on delete cascade,
  link_thread_id uuid references private.file_share_threads(id) on delete cascade,
  asked_by uuid not null references auth.users(id) on delete cascade,
  active boolean not null default true,
  note text,
  revision bigint not null check (revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  constraint comment_agent_asks_one_thread check (num_nonnulls(project_thread_id, link_thread_id) = 1),
  constraint comment_agent_asks_note_length check (note is null or char_length(note) <= 2000),
  unique (project_thread_id, asked_by),
  unique (link_thread_id, asked_by)
);
create index comment_agent_asks_caller_idx on private.comment_agent_asks(project_id, asked_by, revision);
create index comment_agent_asks_asked_by_idx on private.comment_agent_asks(asked_by);
alter table private.comment_agent_asks enable row level security;
revoke all on table private.comment_agent_asks from public, anon, authenticated;
create policy "Agent handoffs are available only through checked functions"
  on private.comment_agent_asks for all to anon, authenticated using (false) with check (false);

create table private.link_comment_answers (
  id uuid primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  thread_id uuid not null references private.file_share_threads(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  agent_client_id text not null check (char_length(agent_client_id) >= 1 and char_length(agent_client_id) <= 255),
  body text not null check (char_length(body) >= 1 and char_length(body) <= 100000 and body ~ '\S'),
  file_version bigint check (file_version is null or file_version > 0),
  created_at timestamptz not null default clock_timestamp()
);
create index link_comment_answers_thread_idx on private.link_comment_answers(thread_id, created_at, id);
create index link_comment_answers_project_idx on private.link_comment_answers(project_id);
create index link_comment_answers_author_idx on private.link_comment_answers(author_id);
alter table private.link_comment_answers enable row level security;
revoke all on table private.link_comment_answers from public, anon, authenticated;
create policy "Private link answers are available only through checked owner functions"
  on private.link_comment_answers for all to anon, authenticated using (false) with check (false);

-- Internal projections run only within functions that already checked access.
-- Current permission, not the permission at ask time, controls visibility.
create function private.comment_agent_ask_json(thread_id uuid, source text)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('asked_by', private.comment_person(a.asked_by),
    'note', a.note, 'revision', a.revision, 'created_at', a.created_at)
  from private.comment_agent_asks a
  where a.asked_by = (select auth.uid()) and a.active
    and ((source = 'project' and a.project_thread_id = thread_id
      and private.project_role(a.project_id) in ('owner', 'editor', 'commenter'))
      or (source = 'link' and a.link_thread_id = thread_id
        and private.project_role(a.project_id) = 'owner'))
$$;
revoke all on function private.comment_agent_ask_json(uuid, text) from public, anon, authenticated;

create function private.link_comment_answer_json(c private.link_comment_answers)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'author', private.comment_person(c.author_id),
    'via_agent', true, 'agent', private.agent_name(c.agent_client_id), 'body', c.body,
    'created_at', c.created_at, 'edited_at', null, 'deleted_at', null, 'file_version', c.file_version)
$$;
revoke all on function private.link_comment_answer_json(private.link_comment_answers) from public, anon, authenticated;

create function private.owner_link_thread_json(t private.file_share_threads)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', t.id, 'source', 'link', 'share_id', s.id,
    'retired_link', s.revoked_at is not null or f.id is null,
    'file_id', s.file_id, 'path', coalesce(f.path,
      (select v.path from public.file_versions v where v.file_id = s.file_id and v.project_id = s.project_id
        order by v.version desc limit 1)),
    'file_deleted', f.id is null, 'file_version', t.file_version, 'anchor', t.anchor,
    'created_at', t.created_at, 'resolved_at', t.resolved_at,
    'resolved_by', private.file_share_author(t.resolved_by),
    'ask_agent', private.comment_agent_ask_json(t.id, 'link') is not null,
    'agent_ask', private.comment_agent_ask_json(t.id, 'link'),
    'comments', coalesce((select jsonb_agg(private.file_share_comment_json(c) order by c.created_at, c.id)
      from private.file_share_comments c where c.thread_id = t.id), '[]'::jsonb),
    'private_answers', coalesce((select jsonb_agg(private.link_comment_answer_json(c) order by c.created_at, c.id)
      from private.link_comment_answers c where c.thread_id = t.id), '[]'::jsonb))
  from private.file_shares s left join public.project_files f on f.id = s.file_id and f.project_id = s.project_id
  where s.id = t.share_id and private.project_role(s.project_id) = 'owner'
$$;
revoke all on function private.owner_link_thread_json(private.file_share_threads) from public, anon, authenticated;

-- Never let normal project writes fall through to public link tables. The
-- informative error is restricted to an owner who can already read the id.
create function private.refuse_link_thread_write(thread_id uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  if exists (select 1 from private.file_share_threads t join private.file_shares s on s.id = t.share_id
    where t.id = thread_id and private.project_role(s.project_id) = 'owner') then
    raise exception 'Link threads are read only here. Only signed-in people can reply or resolve on the shared page; requested agent answers stay private.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.refuse_link_thread_write(uuid) from public, anon, authenticated;

-- A request can be withdrawn after resolution; new requests need an open
-- thread. A no-op retains the cursor. A note change is a new instruction.
create function private.set_comment_ask_agent(thread_id uuid, ask boolean, note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := private.require_user(); p public.projects; t public.comment_threads;
  lt private.file_share_threads; s private.file_shares; a private.comment_agent_asks;
  pid uuid; rev bigint; normalized_note text := nullif(btrim(note), ''); result jsonb;
begin
  if private.is_oauth_client() or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
    or not exists (select 1 from auth.users where id = uid) then
    raise exception 'Only a signed-in person can ask an agent' using errcode = '42501';
  end if;
  perform private.check_limit('comment_writes_per_minute');
  if thread_id is null or ask is null then raise exception 'Thread id and ask are required' using errcode = '22023'; end if;
  if char_length(normalized_note) > 2000 then raise exception 'An agent note is at most 2000 characters' using errcode = '22023'; end if;
  select * into t from public.comment_threads ct where ct.id = thread_id;
  if t.id is not null then pid := private.comment_project(t.project_id);
  else
    select * into lt from private.file_share_threads ft where ft.id = thread_id;
    select * into s from private.file_shares fs where fs.id = lt.share_id;
    if s.id is null or private.project_role(s.project_id) is distinct from 'owner' then
      raise exception 'Comment unavailable' using errcode = '42501';
    end if;
    pid := s.project_id;
  end if;
  p := private.lock_project_for_comment(pid);
  -- Recheck after the project lock, including ownership transfer and deletion.
  if t.id is not null then
    select * into t from public.comment_threads ct where ct.id = thread_id and ct.project_id = p.id;
    if t.id is null then raise exception 'Comment unavailable' using errcode = '42501'; end if;
    if ask and t.resolved_at is not null then raise exception 'Only open threads can be handed to an agent' using errcode = '55000'; end if;
  else
    select * into lt from private.file_share_threads ft where ft.id = thread_id and ft.share_id = s.id;
    if lt.id is null or p.owner_id <> uid then raise exception 'Comment unavailable' using errcode = '42501'; end if;
    if ask and lt.resolved_at is not null then raise exception 'Only open threads can be handed to an agent' using errcode = '55000'; end if;
  end if;
  select * into a from private.comment_agent_asks ca where ca.asked_by = uid
    and ((t.id is not null and ca.project_thread_id = t.id) or (lt.id is not null and ca.link_thread_id = lt.id));
  if (a.id is null and not ask) or (a.active = ask and (not ask or a.note is not distinct from normalized_note)) then
    result := case when t.id is not null then private.thread_json(t) else private.owner_link_thread_json(lt) end;
    return jsonb_build_object('revision', p.revision, 'thread', result);
  end if;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id returning revision into rev;
  if a.id is null then
    insert into private.comment_agent_asks(project_id, project_thread_id, link_thread_id, asked_by, active, note, revision)
      values(p.id, t.id, lt.id, uid, ask, normalized_note, rev);
  else
    update private.comment_agent_asks ca set active = ask, note = normalized_note, revision = rev, created_at = clock_timestamp()
      where ca.id = a.id;
  end if;
  result := case when t.id is not null then private.thread_json(t) else private.owner_link_thread_json(lt) end;
  return jsonb_build_object('revision', rev, 'thread', result);
end;
$$;
revoke all on function private.set_comment_ask_agent(uuid, boolean, text) from public, anon;
grant execute on function private.set_comment_ask_agent(uuid, boolean, text) to authenticated;
create function public.set_comment_ask_agent(thread_id uuid, ask boolean, note text default null)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.set_comment_ask_agent(thread_id, ask, note) $$;
revoke all on function public.set_comment_ask_agent(uuid, boolean, text) from public, anon;
grant execute on function public.set_comment_ask_agent(uuid, boolean, text) to authenticated;

create function private.answer_link_comment(thread_id uuid, comment_id uuid, body text, file_version bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := private.require_user(); p public.projects; s private.file_shares;
  t private.file_share_threads; c private.link_comment_answers; rev bigint;
begin
  if not private.is_oauth_client() or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
    or not exists (select 1 from auth.users where id = uid) then
    raise exception 'Only the owner''s agent can write a private link answer' using errcode = '42501';
  end if;
  perform private.check_limit('comment_writes_per_minute');
  select * into t from private.file_share_threads ft where ft.id = thread_id;
  select * into s from private.file_shares fs where fs.id = t.share_id;
  if s.id is null or private.project_role(s.project_id) is distinct from 'owner' then
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;
  p := private.lock_project_for_comment(s.project_id, true);
  select * into t from private.file_share_threads ft where ft.id = thread_id and ft.share_id = s.id;
  if t.id is null or p.owner_id <> uid then raise exception 'Comment unavailable' using errcode = '42501'; end if;
  -- Retrying one's own committed answer is safe, even after withdrawal.
  select * into c from private.link_comment_answers ca where ca.id = comment_id;
  if c.id is not null then
    if c.thread_id = t.id and c.author_id = uid and c.agent_client_id = nullif(auth.jwt() ->> 'client_id', '') then
      return jsonb_build_object('revision', p.revision, 'comment', private.link_comment_answer_json(c));
    end if;
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
  if t.resolved_at is not null or not exists(select 1 from private.comment_agent_asks a
    where a.link_thread_id = t.id and a.asked_by = uid and a.active) then
    raise exception 'The owner must ask an agent about this open link thread first' using errcode = '42501';
  end if;
  perform private.check_comment_body(body);
  if comment_id is null then raise exception 'A comment id is required' using errcode = '22023'; end if;
  if file_version is not null and not exists (select 1 from public.file_versions v
    where v.project_id = p.id and v.file_id = s.file_id and v.version = file_version) then
    raise exception 'No such version of this file' using errcode = '22023';
  end if;
  if (select count(*) from private.link_comment_answers a where a.project_id = p.id) >= 10000 then
    raise exception 'A project can hold at most 10000 private link answers' using errcode = '54000';
  end if;
  insert into private.link_comment_answers(id, project_id, thread_id, author_id, agent_client_id, body, file_version)
    values(comment_id, p.id, t.id, uid, nullif(auth.jwt() ->> 'client_id', ''), body, file_version)
    on conflict(id) do nothing returning * into c;
  if c.id is null then raise exception 'Comment unavailable' using errcode = '42501'; end if;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id returning revision into rev;
  return jsonb_build_object('revision', rev, 'comment', private.link_comment_answer_json(c));
end;
$$;
revoke all on function private.answer_link_comment(uuid, uuid, text, bigint) from public, anon;
grant execute on function private.answer_link_comment(uuid, uuid, text, bigint) to authenticated;
create function public.answer_link_comment(thread_id uuid, comment_id uuid, body text, file_version bigint default null)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.answer_link_comment(thread_id, comment_id, body, file_version) $$;
revoke all on function public.answer_link_comment(uuid, uuid, text, bigint) from public, anon;
grant execute on function public.answer_link_comment(uuid, uuid, text, bigint) to authenticated;

-- Public discussion still uses its existing token/human write checks. Only
-- the project's revision signal changes, so owner workbenches refresh their
-- merged discussion without polling or downloading file bodies again.
create function private.signal_link_discussion_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare sid uuid;
begin
  if tg_table_name = 'file_share_threads' then
    sid := case when tg_op = 'DELETE' then old.share_id else new.share_id end;
  else
    select t.share_id into sid from private.file_share_threads t
      where t.id = case when tg_op = 'DELETE' then old.thread_id else new.thread_id end;
  end if;
  update public.projects p set revision = revision + 1, updated_at = now()
    from private.file_shares s where s.id = sid and p.id = s.project_id;
  return null;
end;
$$;
revoke all on function private.signal_link_discussion_change() from public, anon, authenticated;
create trigger signal_link_thread_change after insert or update or delete on private.file_share_threads
  for each row execute function private.signal_link_discussion_change();
create trigger signal_link_comment_change after insert or update or delete on private.file_share_comments
  for each row execute function private.signal_link_discussion_change();
