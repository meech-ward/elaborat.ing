SET local check_function_bodies = off;

REVOKE ALL ON TABLE "public"."comment_threads" FROM "authenticated";

DROP TRIGGER "queue_ask_agent_events" ON "public"."comment_threads";

DROP TRIGGER "queue_comment_events" ON "public"."comments";

ALTER TABLE "private"."file_shares"
  DROP CONSTRAINT "file_shares_project_id_file_id_key";

DROP FUNCTION "private"."queue_comment_events"();

DROP FUNCTION "private"."set_comment_ask_agent"(uuid, boolean);

DROP FUNCTION "public"."set_comment_ask_agent"(uuid, boolean);

CREATE TABLE "private"."comment_agent_asks" (
  "id"                uuid                     NOT NULL DEFAULT gen_random_uuid(),
  "project_id"        uuid                     NOT NULL,
  "project_thread_id" uuid,
  "link_thread_id"    uuid,
  "asked_by"          uuid                     NOT NULL,
  "active"            boolean                  NOT NULL DEFAULT true,
  "note"              text,
  "revision"          bigint                   NOT NULL,
  "created_at"        timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "comment_agent_asks_link_thread_id_asked_by_key" UNIQUE (link_thread_id, asked_by),
  CONSTRAINT "comment_agent_asks_note_length" CHECK (((note IS NULL) OR (char_length(note) <= 2000))),
  CONSTRAINT "comment_agent_asks_one_thread" CHECK ((num_nonnulls(project_thread_id, link_thread_id) = 1)),
  CONSTRAINT "comment_agent_asks_pkey" PRIMARY KEY (id),
  CONSTRAINT "comment_agent_asks_project_thread_id_asked_by_key" UNIQUE (project_thread_id, asked_by),
  CONSTRAINT "comment_agent_asks_revision_check" CHECK ((revision > 0))
);

ALTER TABLE "private"."comment_agent_asks"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "private"."link_comment_answers" (
  "id"              uuid                     NOT NULL,
  "project_id"      uuid                     NOT NULL,
  "thread_id"       uuid                     NOT NULL,
  "author_id"       uuid,
  "agent_client_id" text                     NOT NULL,
  "body"            text                     NOT NULL,
  "file_version"    bigint,
  "created_at"      timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT "link_comment_answers_agent_client_id_check" CHECK (((char_length(agent_client_id) >= 1) AND (char_length(agent_client_id) <= 255))),
  CONSTRAINT "link_comment_answers_body_check" CHECK (((char_length(body) >= 1) AND (char_length(body) <= 100000) AND (body ~ '\S'::text))),
  CONSTRAINT "link_comment_answers_file_version_check" CHECK (((file_version IS NULL) OR (file_version > 0))),
  CONSTRAINT "link_comment_answers_pkey" PRIMARY KEY (id)
);

ALTER TABLE "private"."link_comment_answers"
  ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION private.add_comment (
  project_id   uuid,
  thread_id    uuid,
  file_id      uuid,
  file_version bigint,
  anchor       jsonb,
  body         text,
  ask_agent    boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  p public.projects;
  t public.comment_threads;
  new_revision bigint;
begin
  perform private.check_limit('comment_writes_per_minute');
  if add_comment.project_id is null or add_comment.thread_id is null or add_comment.file_id is null
    or add_comment.file_version is null or add_comment.file_version <= 0 then
    raise exception 'Project, thread and file ids and a positive file version are required' using errcode = '22023';
  end if;
  perform private.check_comment_body(add_comment.body);
  if not coalesce(private.is_valid_comment_anchor(add_comment.anchor), false) then
    raise exception 'Invalid anchor' using errcode = '22023';
  end if;
  if coalesce(add_comment.ask_agent, false) and (private.is_oauth_client()
    or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
    or not exists (select 1 from auth.users where id = uid)) then
    raise exception 'Only a signed-in person can ask an agent' using errcode = '42501';
  end if;

  p := private.lock_project_for_comment(add_comment.project_id, true);

  select * into t from public.comment_threads ct
  where ct.id = add_comment.thread_id and ct.project_id in (select private.readable_project_ids());
  if t.id is not null then
    if t.project_id = p.id and t.file_id = add_comment.file_id and t.created_by = uid then
      return jsonb_build_object('revision', p.revision, 'thread', private.thread_json(t));
    end if;
    raise exception 'This comment id was already used' using errcode = '22023';
  end if;
  if exists (
    select 1 from private.deleted_comment_threads d where d.project_id = p.id and d.id = add_comment.thread_id
  ) then
    raise exception 'This comment was deleted' using errcode = '22023';
  end if;

  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;
  if not exists (
    select 1 from public.project_files f where f.id = add_comment.file_id and f.project_id = p.id
  ) then
    raise exception 'No such file in this project' using errcode = '22023';
  end if;
  if (select count(*) from public.comment_threads ct
      where ct.project_id = p.id and ct.file_id = add_comment.file_id) >= 1000 then
    raise exception 'A file can have at most 1000 comment threads' using errcode = '54000';
  end if;
  if (select count(*) from public.comments c where c.project_id = p.id) >= 10000 then
    raise exception 'A project can hold at most 10000 comments' using errcode = '54000';
  end if;

  -- The project is locked, so this write takes the next revision.
  insert into public.comment_threads (id, project_id, file_id, file_version, anchor, created_by)
  values (add_comment.thread_id, p.id, add_comment.file_id, add_comment.file_version, add_comment.anchor, uid)
  on conflict (id) do nothing
  returning * into t;
  if t.id is null then
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;
  insert into public.comments (thread_id, project_id, author_id, agent_client_id, body)
  values (t.id, p.id, uid, nullif((select auth.jwt()) ->> 'client_id', ''), add_comment.body);

  update public.projects set revision = revision + 1, updated_at = now()
  where id = p.id
  returning revision into new_revision;
  if coalesce(add_comment.ask_agent, false) then
    insert into private.comment_agent_asks(project_id, project_thread_id, asked_by, revision)
      values(p.id, t.id, uid, new_revision);
  end if;
  return jsonb_build_object('revision', new_revision, 'thread', private.thread_json(t));
end;
$function$;

CREATE OR REPLACE FUNCTION private.answer_link_comment (
  thread_id    uuid,
  comment_id   uuid,
  body         text,
  file_version bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.comment_agent_ask_json (
  thread_id uuid,
  source    text
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select jsonb_build_object('asked_by', private.comment_person(a.asked_by),
    'note', a.note, 'revision', a.revision, 'created_at', a.created_at)
  from private.comment_agent_asks a
  where a.asked_by = (select auth.uid()) and a.active
    and ((source = 'project' and a.project_thread_id = thread_id
      and private.project_role(a.project_id) in ('owner', 'editor', 'commenter'))
      or (source = 'link' and a.link_thread_id = thread_id
        and private.project_role(a.project_id) = 'owner'))
$function$;

CREATE OR REPLACE FUNCTION private.comment_event_delivery (
  subscription_id text,
  comment_id      uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  s public.event_subscriptions;
  target record;
  own_request private.comment_agent_asks;
  secrets jsonb;
  file_path text;
begin
  select * into s from public.event_subscriptions o where o.id = comment_event_delivery.subscription_id;
  if s.id is null then
    return jsonb_build_object('deliver', false, 'reason', 'no_subscription');
  end if;
  if s.expires_at <= now() then
    return jsonb_build_object('deliver', false, 'reason', 'expired');
  end if;
  if s.delivery_failed_at is not null then
    return jsonb_build_object('deliver', false, 'reason', 'delivery_failed');
  end if;
  if not private.agent_connected(s.user_id, s.client_id) then
    delete from public.event_subscriptions o where o.id = s.id;
    return jsonb_build_object('deliver', false, 'reason', 'agent_disconnected');
  end if;
  if not private.person_can_read_project(s.user_id, s.project_id) then
    delete from public.event_subscriptions o where o.id = s.id;
    return jsonb_build_object('deliver', false, 'reason', 'no_access');
  end if;

  select c.id as comment_id, t.id as thread_id, t.file_id, t.project_id, t.anchor,
      c.body, c.created_at, t.resolved_at, 'project'::text as source
    into target from public.comments c join public.comment_threads t on t.id = c.thread_id
    where c.id = comment_event_delivery.comment_id and c.agent_client_id is null and c.deleted_at is null;
  if not found then
    select c.id as comment_id, t.id as thread_id, s2.file_id, s2.project_id, t.anchor,
        c.body, c.created_at, t.resolved_at, 'link'::text as source
      into target from private.file_share_comments c
      join private.file_share_threads t on t.id = c.thread_id
      join private.file_shares s2 on s2.id = t.share_id
      where c.id = comment_event_delivery.comment_id and c.deleted_at is null;
  end if;
  if target.comment_id is null or target.project_id <> s.project_id or target.resolved_at is not null then
    return jsonb_build_object('deliver', false, 'reason', 'not_asked');
  end if;
  select * into own_request from private.comment_agent_asks a where a.project_id = s.project_id
    and a.asked_by = s.user_id and a.active
    and ((target.source = 'project' and a.project_thread_id = target.thread_id)
      or (target.source = 'link' and a.link_thread_id = target.thread_id));
  if own_request.id is null or not exists (
    select 1 from public.projects p where p.id = s.project_id and
      (p.owner_id = s.user_id or (target.source = 'project' and exists (
        select 1 from public.project_members m where m.project_id = p.id and m.user_id = s.user_id
          and m.accepted_at is not null and m.role in ('editor', 'commenter'))))) then
    return jsonb_build_object('deliver', false, 'reason', 'not_asked');
  end if;
  if s.file_id is not null and target.file_id <> s.file_id then
    return jsonb_build_object('deliver', false, 'reason', 'other_file');
  end if;

  select jsonb_agg(d.decrypted_secret order by d.id = s.secret_id desc) into secrets
  from vault.decrypted_secrets d
  where d.id = s.secret_id or (d.id = s.previous_secret_id and s.previous_secret_until > now());
  if secrets is null then
    return jsonb_build_object('deliver', false, 'reason', 'no_secret');
  end if;
  file_path := coalesce(
    (select f.path from public.project_files f where f.id = target.file_id and f.project_id = target.project_id),
    (select v.path from public.file_versions v
     where v.file_id = target.file_id and v.project_id = target.project_id
     order by v.version desc limit 1),
    ''
  );
  return jsonb_build_object(
    'deliver', true,
    'url', s.callback_url,
    'secrets', secrets,
    'timestamp', own_request.created_at,
    'data', jsonb_build_object(
      'project_id', s.project_id,
      'source', target.source,
      'path', file_path,
      'thread_id', target.thread_id,
      'comment_id', target.comment_id,
      'quote', left(coalesce(target.anchor -> 'quote' ->> 'exact', target.anchor ->> 'label', ''), 200),
      'text', left(target.body, 500)
    )
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.get_file_share (
  project_id uuid,
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare uid uuid := private.file_share_person(); s private.file_shares;
begin
  if not exists (select 1 from public.projects p where p.id = get_file_share.project_id and p.owner_id = uid)
    or not exists (select 1 from public.project_files f where f.id = get_file_share.file_id and f.project_id = get_file_share.project_id) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  select * into s from private.file_shares fs
  where fs.project_id = get_file_share.project_id and fs.file_id = get_file_share.file_id
  order by (fs.revoked_at is null) desc, fs.created_at desc, fs.id desc limit 1;
  return case when s.id is null then null else private.file_share_owner_json(s) end;
end;
$function$;

CREATE OR REPLACE FUNCTION private.link_comment_answer_json (
  c private.link_comment_answers
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select jsonb_build_object('id', c.id, 'author', private.comment_person(c.author_id),
    'via_agent', true, 'agent', private.agent_name(c.agent_client_id), 'body', c.body,
    'created_at', c.created_at, 'edited_at', null, 'deleted_at', null, 'file_version', c.file_version)
$function$;

CREATE OR REPLACE FUNCTION private.list_comments (
  project_id uuid,
  file_id    uuid    DEFAULT NULL::uuid,
  ask_agent  boolean DEFAULT false,
  since      bigint  DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  p public.projects;
begin
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if list_comments.since is not null and not coalesce(list_comments.ask_agent, false) then
    raise exception 'since works with ask_agent' using errcode = '22023';
  end if;
  select * into p from public.projects where id = list_comments.project_id;
  if p.id is null or private.project_role(p.id) is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'project_id', p.id,
    'revision', p.revision,
    'threads', coalesce((select jsonb_agg(item order by item ->> 'created_at', item ->> 'id') from (
      select private.thread_json(t) as item from public.comment_threads t
      where t.project_id = p.id
        and (list_comments.file_id is null or t.file_id = list_comments.file_id)
        and (not coalesce(list_comments.ask_agent, false) or (t.resolved_at is null and exists (
          select 1 from private.comment_agent_asks a where a.project_thread_id = t.id
            and a.asked_by = uid and a.active and private.project_role(p.id) in ('owner', 'editor', 'commenter')
            and (list_comments.since is null or a.revision > list_comments.since))))
      union all
      select private.owner_link_thread_json(t) as item
      from private.file_share_threads t join private.file_shares s on s.id = t.share_id
      where s.project_id = p.id and p.owner_id = uid
        and (list_comments.file_id is null or s.file_id = list_comments.file_id)
        and (not coalesce(list_comments.ask_agent, false) or (t.resolved_at is null and exists (
          select 1 from private.comment_agent_asks a where a.link_thread_id = t.id
            and a.asked_by = uid and a.active
            and (list_comments.since is null or a.revision > list_comments.since))))
    ) threads), '[]'::jsonb)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.owner_link_thread_json (
  t private.file_share_threads
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.queue_ask_agent_events()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare latest uuid; file uuid;
begin
  if not new.active or (tg_op = 'UPDATE' and new.revision = old.revision) then return null; end if;
  if new.project_thread_id is not null then
    select t.file_id into file from public.comment_threads t
      where t.id = new.project_thread_id and t.resolved_at is null;
    select c.id into latest from public.comments c
      where c.thread_id = new.project_thread_id and c.agent_client_id is null and c.body is not null
      order by c.created_at desc, c.id desc limit 1;
  else
    select s.file_id into file from private.file_share_threads t join private.file_shares s on s.id = t.share_id
      where t.id = new.link_thread_id and t.resolved_at is null;
    select c.id into latest from private.file_share_comments c
      where c.thread_id = new.link_thread_id and c.body is not null
      order by c.created_at desc, c.id desc limit 1;
  end if;
  if latest is not null and file is not null then
    perform private.queue_comment_event(new.asked_by, new.project_id, file, latest);
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.refuse_link_thread_write (
  thread_id uuid
)
  RETURNS void
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  AS $function$
begin
  if exists (select 1 from private.file_share_threads t join private.file_shares s on s.id = t.share_id
    where t.id = thread_id and private.project_role(s.project_id) = 'owner') then
    raise exception 'Link threads are read only here. Only signed-in people can reply or resolve on the shared page; requested agent answers stay private.' using errcode = '42501';
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.reply_comment (
  thread_id    uuid,
  comment_id   uuid,
  body         text,
  file_version bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  p public.projects;
  t public.comment_threads;
  c public.comments;
  new_revision bigint;
begin
  perform private.check_limit('comment_writes_per_minute');
  if reply_comment.thread_id is null or reply_comment.comment_id is null then
    raise exception 'Thread and comment ids are required' using errcode = '22023';
  end if;
  perform private.check_comment_body(reply_comment.body);

  perform private.refuse_link_thread_write(reply_comment.thread_id);
  p := private.lock_project_for_comment(
    private.comment_project((select ct.project_id from public.comment_threads ct where ct.id = reply_comment.thread_id)),
    true
  );
  -- Every comment write locks the project first, so the thread cannot change now.
  select * into t from public.comment_threads ct where ct.id = reply_comment.thread_id and ct.project_id = p.id;
  if t.id is null then
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;

  select * into c from public.comments cm
  where cm.id = reply_comment.comment_id and cm.project_id in (select private.readable_project_ids());
  if c.id is not null then
    if c.thread_id = t.id and c.author_id = uid then
      return jsonb_build_object('revision', p.revision, 'comment', private.comment_json(c));
    end if;
    raise exception 'This comment id was already used' using errcode = '22023';
  end if;

  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;
  if reply_comment.file_version is not null and not exists (
    select 1 from public.file_versions v
    where v.project_id = p.id and v.file_id = t.file_id and v.version = reply_comment.file_version
  ) then
    raise exception 'No such version of this file' using errcode = '22023';
  end if;
  if (select count(*) from public.comments cm where cm.project_id = p.id) >= 10000 then
    raise exception 'A project can hold at most 10000 comments' using errcode = '54000';
  end if;

  insert into public.comments (id, thread_id, project_id, author_id, agent_client_id, body, file_version)
  values (
    reply_comment.comment_id, t.id, p.id, uid, nullif((select auth.jwt()) ->> 'client_id', ''), reply_comment.body,
    reply_comment.file_version
  )
  on conflict (id) do nothing
  returning * into c;
  if c.id is null then
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;

  update public.projects set revision = revision + 1, updated_at = now()
  where id = p.id
  returning revision into new_revision;
  if not private.is_oauth_client() then
    update private.comment_agent_asks a set revision = new_revision, created_at = clock_timestamp()
      where a.project_thread_id = t.id and a.asked_by = uid and a.active;
  end if;
  return jsonb_build_object('revision', new_revision, 'comment', private.comment_json(c));
end;
$function$;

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
  if t.id is not null then pid := t.project_id;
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

CREATE OR REPLACE FUNCTION private.set_comment_resolved (
  thread_id uuid,
  resolved  boolean
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  p public.projects;
  t public.comment_threads;
  new_revision bigint;
begin
  perform private.check_limit('comment_writes_per_minute');
  if set_comment_resolved.thread_id is null or set_comment_resolved.resolved is null then
    raise exception 'Thread id and resolved are required' using errcode = '22023';
  end if;

  perform private.refuse_link_thread_write(set_comment_resolved.thread_id);
  p := private.lock_project_for_comment(
    private.comment_project((select ct.project_id from public.comment_threads ct where ct.id = set_comment_resolved.thread_id))
  );
  select * into t from public.comment_threads ct where ct.id = set_comment_resolved.thread_id and ct.project_id = p.id;
  if t.id is null then
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;
  if (t.resolved_at is not null) = set_comment_resolved.resolved then
    return jsonb_build_object('revision', p.revision, 'thread', private.thread_json(t));
  end if;

  update public.projects set revision = revision + 1, updated_at = now()
  where id = p.id
  returning revision into new_revision;
  update public.comment_threads ct
  set resolved_at = case when set_comment_resolved.resolved then now() end,
      resolved_by = case when set_comment_resolved.resolved then uid end
  where ct.id = t.id
  returning * into t;
  if not set_comment_resolved.resolved and not private.is_oauth_client() then
    update private.comment_agent_asks a set revision = new_revision, created_at = clock_timestamp()
      where a.project_thread_id = t.id and a.asked_by = uid and a.active;
  end if;
  return jsonb_build_object('revision', new_revision, 'thread', private.thread_json(t));
end;
$function$;

CREATE OR REPLACE FUNCTION private.set_file_share (
  project_id   uuid,
  file_id      uuid,
  enabled      boolean,
  replace_link boolean DEFAULT false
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
    insert into private.file_shares(project_id, file_id, token, created_at)
      values(p.id, set_file_share.file_id, encode(extensions.gen_random_bytes(32), 'hex'), clock_timestamp()) returning * into s;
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

CREATE OR REPLACE FUNCTION private.signal_link_discussion_change()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.thread_json (
  t public.comment_threads
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select jsonb_build_object(
    'id', t.id,
    'source', 'project',
    'file_id', t.file_id,
    'path', coalesce(
      (select f.path from public.project_files f where f.id = t.file_id and f.project_id = t.project_id),
      (select v.path from public.file_versions v
       where v.file_id = t.file_id and v.project_id = t.project_id
       order by v.version desc limit 1)
    ),
    'file_deleted', not exists (
      select 1 from public.project_files f where f.id = t.file_id and f.project_id = t.project_id
    ),
    'file_version', t.file_version,
    'anchor', t.anchor,
    'created_at', t.created_at,
    'resolved_at', t.resolved_at,
    'resolved_by', private.comment_person(t.resolved_by),
    'ask_agent', private.comment_agent_ask_json(t.id, 'project') is not null,
    'agent_ask', private.comment_agent_ask_json(t.id, 'project'),
    'comments', coalesce(
      (select jsonb_agg(private.comment_json(c) order by c.created_at, c.id)
       from public.comments c where c.thread_id = t.id),
      '[]'::jsonb
    )
  )
$function$;

CREATE OR REPLACE FUNCTION public.answer_link_comment (
  thread_id    uuid,
  comment_id   uuid,
  body         text,
  file_version bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.answer_link_comment(thread_id, comment_id, body, file_version) $function$;

REVOKE ALL ON FUNCTION "public"."answer_link_comment"(uuid, uuid, text, bigint) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.set_comment_ask_agent (
  thread_id uuid,
  ask       boolean,
  note      text    DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$ select private.set_comment_ask_agent(thread_id, ask, note) $function$;

REVOKE ALL ON FUNCTION "public"."set_comment_ask_agent"(uuid, boolean, text) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "private"."comment_agent_asks"
  ADD CONSTRAINT "comment_agent_asks_asked_by_fkey" FOREIGN KEY (asked_by) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE "private"."comment_agent_asks"
  ADD CONSTRAINT "comment_agent_asks_link_thread_id_fkey" FOREIGN KEY (link_thread_id) REFERENCES private.file_share_threads(id) ON DELETE CASCADE;

ALTER TABLE "private"."comment_agent_asks"
  ADD CONSTRAINT "comment_agent_asks_project_id_fkey" FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE "private"."comment_agent_asks"
  ADD CONSTRAINT "comment_agent_asks_project_thread_id_fkey" FOREIGN KEY (project_thread_id) REFERENCES public.comment_threads(id) ON DELETE CASCADE;

ALTER TABLE "private"."link_comment_answers"
  ADD CONSTRAINT "link_comment_answers_author_id_fkey" FOREIGN KEY (author_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE "private"."link_comment_answers"
  ADD CONSTRAINT "link_comment_answers_project_id_fkey" FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE "private"."link_comment_answers"
  ADD CONSTRAINT "link_comment_answers_thread_id_fkey" FOREIGN KEY (thread_id) REFERENCES private.file_share_threads(id) ON DELETE CASCADE;

CREATE INDEX comment_agent_asks_asked_by_idx ON private.comment_agent_asks USING btree (asked_by);

CREATE INDEX comment_agent_asks_caller_idx ON private.comment_agent_asks USING btree (project_id, asked_by, revision);

CREATE UNIQUE INDEX file_shares_active_file_idx ON private.file_shares USING btree (project_id, file_id)
  WHERE (revoked_at IS NULL);

CREATE INDEX link_comment_answers_author_idx ON private.link_comment_answers USING btree (author_id);

CREATE INDEX link_comment_answers_project_idx ON private.link_comment_answers USING btree (project_id);

CREATE INDEX link_comment_answers_thread_idx ON private.link_comment_answers USING btree (thread_id, created_at, id);

CREATE TRIGGER queue_ask_agent_events
  AFTER INSERT OR UPDATE ON private.comment_agent_asks
  FOR EACH ROW
  EXECUTE FUNCTION private.queue_ask_agent_events();

CREATE TRIGGER signal_link_comment_change
  AFTER INSERT OR DELETE OR UPDATE ON private.file_share_comments
  FOR EACH ROW
  EXECUTE FUNCTION private.signal_link_discussion_change();

CREATE TRIGGER signal_link_thread_change
  AFTER INSERT OR DELETE OR UPDATE ON private.file_share_threads
  FOR EACH ROW
  EXECUTE FUNCTION private.signal_link_discussion_change();

CREATE POLICY "Agent handoffs are available only through checked functions" ON "private"."comment_agent_asks"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "Private link answers are available only through checked owner f" ON "private"."link_comment_answers"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON FUNCTION "private"."answer_link_comment"(uuid, uuid, text, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."answer_link_comment"(uuid, uuid, text, bigint) TO "authenticated", "postgres";

REVOKE ALL ON FUNCTION "private"."comment_agent_ask_json"(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."comment_agent_ask_json"(uuid, text) TO "postgres";

REVOKE ALL ON FUNCTION "private"."link_comment_answer_json"(private.link_comment_answers) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."link_comment_answer_json"(private.link_comment_answers) TO "postgres";

REVOKE ALL ON FUNCTION "private"."owner_link_thread_json"(private.file_share_threads) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."owner_link_thread_json"(private.file_share_threads) TO "postgres";

REVOKE ALL ON FUNCTION "private"."refuse_link_thread_write"(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."refuse_link_thread_write"(uuid) TO "postgres";

REVOKE ALL ON FUNCTION "private"."set_comment_ask_agent"(uuid, boolean, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."set_comment_ask_agent"(uuid, boolean, text) TO "authenticated", "postgres";

REVOKE ALL ON FUNCTION "private"."signal_link_discussion_change"() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."signal_link_discussion_change"() TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."answer_link_comment"(uuid, uuid, text, bigint) TO "authenticated", "postgres";

GRANT EXECUTE ON FUNCTION "public"."set_comment_ask_agent"(uuid, boolean, text) TO "authenticated", "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "private"."comment_agent_asks" TO "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "private"."link_comment_answers" TO "postgres";

REVOKE ALL ("anchor") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("anchor") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("created_at") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("created_at") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("created_by") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("created_by") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("file_id") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("file_id") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("file_version") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("file_version") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("id") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("id") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("project_id") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("project_id") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("resolved_at") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("resolved_at") ON TABLE "public"."comment_threads" TO "authenticated";

REVOKE ALL ("resolved_by") ON TABLE "public"."comment_threads" FROM "authenticated";

GRANT SELECT ("resolved_by") ON TABLE "public"."comment_threads" TO "authenticated";
