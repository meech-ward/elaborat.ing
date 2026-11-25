SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.set_comment_ask_agent (
  thread_id uuid,
  ask       boolean,
  note      text    DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;
