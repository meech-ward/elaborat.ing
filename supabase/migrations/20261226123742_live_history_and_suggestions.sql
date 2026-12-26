SET local check_function_bodies = off;

DROP FUNCTION "private"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint);

DROP FUNCTION "private"."get_note_review"(uuid, uuid);

DROP FUNCTION "private"."save_live_note"(uuid, uuid);

DROP FUNCTION "private"."save_live_text"(uuid, uuid[]);

DROP FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint);

DROP FUNCTION "public"."get_note_review"(uuid, uuid);

DROP FUNCTION "public"."save_live_note"(uuid, uuid);

ALTER TABLE "private"."live_notes"
  ADD COLUMN "stretch_version" bigint;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "stretch_removed" integer NOT NULL DEFAULT 0;

ALTER TABLE "public"."file_versions"
  ADD COLUMN "origin" text NOT NULL DEFAULT 'save'::text;

ALTER TABLE "public"."file_versions"
  ADD COLUMN "origin_version" bigint;

ALTER TABLE "public"."file_versions"
  ADD COLUMN "started_at" timestamp WITH time zone;

ALTER TABLE "public"."file_versions"
  ADD COLUMN "first_version" bigint;

ALTER TABLE "public"."note_reviews"
  ADD COLUMN "displaced" jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION private.accept_live_suggestions (
  project_id        uuid,
  file_id           uuid,
  session_id        uuid,
  user_id           uuid,
  agent_client_id   text,
  expected_sequence bigint,
  mutation_id       uuid,
  request_hash      text,
  label             text,
  update_data       text,
  source            text,
  client_ids        bigint[],
  review_id         uuid,
  expected_version  bigint,
  suggestion_ids    text[],
  suggestions       jsonb,
  displaced         jsonb,
  snapshot          text     DEFAULT NULL::text,
  removed           integer  DEFAULT 0
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects; review public.note_reviews; accepted jsonb; answer jsonb; next_payload jsonb; decided_version jsonb;
  arrived boolean;
begin
  if accept_live_suggestions.agent_client_id is not null then raise exception 'Only a person can accept suggestions' using errcode = '42501'; end if;
  -- Accepting counts as one save, in append_live_note below. The counter comes before the project.
  perform private.count_limit(accept_live_suggestions.user_id, 'saves_per_minute', 0);
  p := private.lock_project_for_live(accept_live_suggestions.project_id, accept_live_suggestions.user_id);
  select * into review from public.note_reviews r
    where r.id = accept_live_suggestions.review_id and r.project_id = p.id and r.file_id = accept_live_suggestions.file_id;
  if review.id is null then raise exception 'Review unavailable' using errcode = '42501'; end if;
  -- The same request again: append_live_note checks whose it is and answers it, and nothing is decided twice.
  arrived := exists (select 1 from private.live_note_updates u
    where u.file_id = review.file_id and u.mutation_id = accept_live_suggestions.mutation_id);
  if not arrived then
    if exists (select 1 from public.note_review_decisions d where d.project_id = p.id and d.mutation_id = accept_live_suggestions.mutation_id) then
      raise exception 'This mutation id was already used for a different change' using errcode = '22023'; end if;
    if review.status <> 'open' or review.version <> accept_live_suggestions.expected_version then
      raise exception 'These suggestions changed. Look at them again.' using errcode = 'PT409', detail = 'live_review'; end if;
    -- One that is displaced in the stored review can have found its words again in the newer text.
    select coalesce(jsonb_agg(s.value order by s.ordinality), '[]'::jsonb) into accepted
      from jsonb_array_elements((review.payload -> 'suggestions') || review.displaced) with ordinality s
      where s.value ->> 'id' = any (accept_live_suggestions.suggestion_ids);
    if jsonb_array_length(accepted) = 0 or jsonb_array_length(accepted) <> cardinality(accept_live_suggestions.suggestion_ids) then
      raise exception 'This suggestion is no longer pending' using errcode = '22023'; end if;
    if private.suggestion_words(accept_live_suggestions.suggestions, accept_live_suggestions.displaced)
      is distinct from private.suggestion_words(review.payload -> 'suggestions', review.displaced, accept_live_suggestions.suggestion_ids) then
      raise exception 'Accepting suggestions cannot change the others' using errcode = '22023'; end if;
    next_payload := review.payload || jsonb_build_object('base', accept_live_suggestions.source, 'suggestions', accept_live_suggestions.suggestions);
    perform private.note_review_payload_source(next_payload);
  end if;
  answer := private.append_live_note(p.id, review.file_id, accept_live_suggestions.session_id, accept_live_suggestions.user_id, null,
    accept_live_suggestions.expected_sequence, accept_live_suggestions.mutation_id, accept_live_suggestions.request_hash, accept_live_suggestions.label,
    accept_live_suggestions.update_data, accept_live_suggestions.source, accept_live_suggestions.client_ids, accept_live_suggestions.snapshot,
    removed => accept_live_suggestions.removed, origin => 'review');
  if arrived then
    select d.result -> 'file_version' into decided_version from public.note_review_decisions d
      where d.project_id = p.id and d.mutation_id = accept_live_suggestions.mutation_id and d.review_id = review.id;
    if decided_version is null then raise exception 'This mutation id was already used for a different change' using errcode = '22023'; end if;
    return answer || jsonb_build_object('version', decided_version, 'review', to_jsonb(review));
  end if;
  if answer ->> 'status' <> 'applied' then return answer; end if;
  update public.note_reviews r set payload = next_payload, displaced = accept_live_suggestions.displaced, base_version = (answer ->> 'version')::bigint,
    path = (select f.path from public.project_files f where f.id = r.file_id),
    version = r.version + 1, updated_by = accept_live_suggestions.user_id, updated_at = now() where r.id = review.id returning * into review;
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,selected,result)
    values(p.id,review.id,accept_live_suggestions.mutation_id,accept_live_suggestions.user_id,'accept',decode(accept_live_suggestions.request_hash,'hex'),accepted,
      jsonb_build_object('review',jsonb_build_object('id',review.id,'version',review.version),'file_version',answer -> 'version'));
  return answer || jsonb_build_object('review', to_jsonb(review));
end;
$function$;

CREATE OR REPLACE FUNCTION private.add_file_share_comment (
  token        text,
  thread_id    uuid,
  comment_id   uuid,
  file_version bigint,
  anchor       jsonb,
  body         text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare uid uuid := private.file_share_person(); s private.file_shares; t private.file_share_threads; c private.file_share_comments;
begin
  s := private.lock_file_share_comment(token);
  if thread_id is null or comment_id is null or file_version is null or file_version <= 0
    or not coalesce(private.is_valid_comment_anchor(anchor), false) then
    raise exception 'A thread id, comment id, file version and valid anchor are required' using errcode = '22023';
  end if;
  select * into t from private.file_share_threads ft where ft.id = add_file_share_comment.thread_id;
  if t.id is not null then
    if t.share_id = s.id and t.created_by = uid and exists (
      select 1 from private.file_share_comments fc where fc.id = add_file_share_comment.comment_id
        and fc.thread_id = t.id and fc.author_id = uid and fc.deleted_at is null
    ) then return jsonb_build_object('thread', private.file_share_thread_json(t)); end if;
    raise exception 'Comment unavailable' using errcode = '42501';
  end if;
  -- While people type in a note, its page is always a moment behind. The anchor's words are looked for in the newer text.
  if not exists (select 1 from public.project_files f where f.id = s.file_id and f.project_id = s.project_id
    and (f.version = add_file_share_comment.file_version or f.version > add_file_share_comment.file_version and private.is_live(f.project_id, f.id))) then
    raise exception 'The file changed. Refresh before commenting.' using errcode = '40001';
  end if;
  perform private.check_file_share_body(s.id, body);
  if (select count(*) from private.file_share_threads ft where ft.share_id = s.id) >= 1000 then
    raise exception 'A shared file can have at most 1000 comment threads' using errcode = '54000';
  end if;
  if (select count(*) from private.file_share_comments fc join private.file_share_threads ft on ft.id = fc.thread_id where ft.share_id = s.id) >= 2000 then
    raise exception 'A shared file can have at most 2000 comments' using errcode = '54000';
  end if;
  insert into private.file_share_threads(id, share_id, file_version, anchor, created_by)
  values(thread_id, s.id, file_version, anchor, uid) on conflict (id) do nothing returning * into t;
  if t.id is null then raise exception 'Comment unavailable' using errcode = '42501'; end if;
  insert into private.file_share_comments(id, thread_id, author_id, body)
  values(comment_id, t.id, uid, body) on conflict (id) do nothing returning * into c;
  if c.id is null then raise exception 'Comment unavailable' using errcode = '42501'; end if;
  return jsonb_build_object('thread', private.file_share_thread_json(t));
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
  if file_version is not null then file_version := private.link_version(p.id, s.file_id, file_version); end if;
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

CREATE OR REPLACE FUNCTION private.append_live_note (
  project_id        uuid,
  file_id           uuid,
  session_id        uuid,
  user_id           uuid,
  agent_client_id   text,
  expected_sequence bigint,
  mutation_id       uuid,
  request_hash      text,
  label             text,
  update_data       text,
  source            text,
  client_ids        bigint[],
  snapshot          text     DEFAULT NULL::text,
  take_in_version   bigint   DEFAULT NULL::bigint,
  removed           integer  DEFAULT 0,
  origin            text     DEFAULT NULL::text,
  origin_version    bigint   DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  taking_in boolean := append_live_note.take_in_version is not null;
  -- It becomes a version of its own, with only this change in it.
  saves boolean := (append_live_note.agent_client_id is not null or append_live_note.origin is not null) and append_live_note.take_in_version is null;
  p public.projects;
  receipt private.live_note_updates;
  room private.live_notes;
  file public.project_files;
  author uuid := append_live_note.user_id;
  agent text := append_live_note.agent_client_id;
  next_sequence bigint;
  growth bigint;
  new_version bigint;
begin
  if saves then
    perform private.count_limit(author, 'saves_per_minute', 0);
  end if;
  -- Anyone in the project may take a save in: it adds nothing of theirs.
  p := private.lock_project_for_live(append_live_note.project_id, author, taking_in);
  select * into receipt from private.live_note_updates u
  where u.file_id = append_live_note.file_id and u.mutation_id = append_live_note.mutation_id;
  if receipt.mutation_id is not null then
    if receipt.actor_id is distinct from author or receipt.request_hash <> append_live_note.request_hash then
      raise exception 'This mutation id was already used for a different change' using errcode = '22023';
    end if;
    return jsonb_build_object('status', 'applied', 'sequence', receipt.sequence);
  end if;

  perform private.hold_live_authors(p.id, array[append_live_note.file_id], case when taking_in then (
    select v.author_id from public.file_versions v
    where v.file_id = append_live_note.file_id and v.version = append_live_note.take_in_version and v.project_id = p.id
  ) else author end);
  select * into room from private.live_notes n
  where n.file_id = append_live_note.file_id and n.project_id = p.id and n.seed_version is not null
  for update;
  if room.session_id is distinct from append_live_note.session_id then
    raise exception 'This note was started again since these edits were made' using errcode = 'PT409', detail = 'live_changed';
  end if;
  if room.sequence <> append_live_note.expected_sequence then
    return jsonb_build_object('status', 'retry');
  end if;
  if coalesce(octet_length(append_live_note.update_data), 0) = 0 or append_live_note.source is null or append_live_note.label is null then
    raise exception 'A checked update is required' using errcode = '22023';
  end if;

  select * into file from public.project_files f where f.id = room.file_id;
  if taking_in then
    if file.version <> append_live_note.take_in_version or file.version <= room.saved_version
      or file.content <> append_live_note.source or room.sequence > room.saved_sequence then
      return jsonb_build_object('status', 'retry');
    end if;
    select v.author_id, v.agent_client_id into author, agent
    from public.file_versions v
    where v.file_id = file.id and v.version = file.version;
  elsif file.version > room.saved_version then
    return jsonb_build_object('status', 'behind');
  end if;

  growth := octet_length(append_live_note.source) - octet_length(room.prepared_source);
  if not taking_in and growth > 0 and p.content_bytes + growth > 67108864 then
    raise exception 'A project can hold at most 64 MiB of files' using errcode = '54000';
  end if;

  insert into private.live_note_clients (file_id, client_id, actor_id, agent_client_id)
  select room.file_id, c.id, author, agent from unnest(append_live_note.client_ids) as c(id)
  on conflict on constraint live_note_clients_pkey do nothing;
  if exists (
    select 1 from private.live_note_clients c
    where c.file_id = room.file_id
      and c.client_id = any (append_live_note.client_ids)
      and (c.actor_id is distinct from author or c.agent_client_id is distinct from agent)
  ) then
    raise exception 'These edits use another writer''s id' using errcode = 'PT409', detail = 'live_writer';
  end if;

  if saves then
    -- What people typed is a version of its own before an agent changes it, so
    -- undoing the agent keeps it.
    perform private.save_live_text(p.id, array[room.file_id]);
    -- That can be the very version being brought back, which then has other text and another number.
    if append_live_note.origin_version is not null and not exists (
      select 1 from public.file_versions v where v.file_id = room.file_id and v.version = append_live_note.origin_version
    ) then
      return jsonb_build_object('status', 'retry');
    end if;
    perform private.count_limit(author, 'saves_per_minute', 1);
  elsif not taking_in and append_live_note.removed >= 100 and not exists (
    select 1 from public.file_versions v
    where v.file_id = file.id and v.version = file.version and v.created_at > now() - interval '2 seconds'
  ) then
    -- So is what was there before a large deletion. Many of those in a row save once in two seconds.
    perform private.save_live_text(p.id, array[room.file_id]);
  end if;

  next_sequence := room.sequence + 1;
  insert into private.live_note_updates (file_id, session_id, sequence, mutation_id, request_hash, update_data, actor_id, agent_client_id, label)
  values (room.file_id, room.session_id, next_sequence, append_live_note.mutation_id, append_live_note.request_hash,
    case when append_live_note.snapshot is null then append_live_note.update_data end, author, agent, append_live_note.label);
  update private.live_notes n
  set sequence = next_sequence,
      prepared_source = append_live_note.source,
      snapshot = coalesce(append_live_note.snapshot, n.snapshot),
      snapshot_sequence = case when append_live_note.snapshot is null then n.snapshot_sequence else next_sequence end,
      saved_version = case when taking_in then file.version else n.saved_version end,
      saved_sequence = case when taking_in then next_sequence else n.saved_sequence end,
      unsaved_since = case when taking_in then null else coalesce(n.unsaved_since, now()) end,
      last_actor_id = author,
      last_agent_client_id = agent,
      stretch_removed = case when taking_in then n.stretch_removed
        else least(n.stretch_removed + least(greatest(append_live_note.removed, 0), 100), 100) end,
      updated_at = now()
  where n.file_id = room.file_id;
  if append_live_note.snapshot is not null then
    update private.live_note_updates u set update_data = null
    where u.file_id = room.file_id and u.session_id = room.session_id and u.update_data is not null;
  end if;
  if not taking_in and growth <> 0 then
    update public.projects set content_bytes = content_bytes + growth where id = p.id;
  end if;

  if saves then
    perform private.save_live_text(p.id, array[room.file_id], coalesce(append_live_note.origin, 'save'), append_live_note.origin_version);
    select n.saved_version into new_version from private.live_notes n where n.file_id = room.file_id;
    if agent is not null then
      perform private.show_agent_activity(array[room.file_id], author, agent);
    end if;
  end if;
  perform realtime.send(jsonb_build_object('session_id', room.session_id, 'sequence', next_sequence), 'changed', 'live:' || room.file_id::text, true);
  return jsonb_build_object('status', 'applied', 'sequence', next_sequence, 'version', new_version);
end;
$function$;

CREATE OR REPLACE FUNCTION private.broadcast_project_change()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform realtime.send(
    jsonb_build_object('revision', new.revision)
      || case when current_setting('app.quiet_save', true) = 'on' then '{"quiet": true}'::jsonb else '{}'::jsonb end,
    'changed',
    'project:' || new.id::text,
    true
  );
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.continues_stretch (
  started_at timestamp with time zone,
  saved_at   timestamp with time zone,
  moment     timestamp with time zone
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select continues_stretch.started_at > continues_stretch.moment - interval '10 minutes'
    and continues_stretch.saved_at > continues_stretch.moment - interval '5 minutes'
    and (continues_stretch.started_at at time zone 'UTC')::date = (continues_stretch.moment at time zone 'UTC')::date
$function$;

CREATE OR REPLACE FUNCTION private.decide_note_review (
  project_id       uuid,
  review_id        uuid,
  expected_version bigint,
  mutation_id      uuid,
  decision         text,
  suggestion_id    text   DEFAULT NULL::text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user(); p public.projects; review public.note_reviews; file public.project_files;
  request_hash bytea; result jsonb; selected jsonb; remaining jsonb := '[]'::jsonb; next_payload jsonb; item jsonb;
  next_source text; shift integer; saved jsonb; file_result jsonb := null; next_displaced jsonb;
begin
  if review_id is null or mutation_id is null or expected_version is null or decision is null or decision not in ('accept','reject') then raise exception 'Invalid review decision' using errcode = '22023'; end if;
  -- The person's counter comes before the project, as in every function that saves
  -- (limits.sql). Accepting is counted below, by save_files.
  perform private.check_limit('saves_per_minute', case decision when 'accept' then 0 else 1 end);
  -- Declining never changes the note, so in a live one a commenter may take back a suggestion of their own.
  if decision = 'reject' and private.project_role(project_id) = 'commenter' and exists (select 1 from public.note_reviews r
    where r.id = review_id and r.project_id = decide_note_review.project_id and private.is_live(r.project_id, r.file_id)) then
    p := private.lock_project_for_comment(project_id, true);
  else p := private.lock_project_for_edit(project_id, true); end if;
  request_hash := sha256(convert_to(jsonb_build_array('decide',project_id,review_id,expected_version,decision,suggestion_id)::text,'UTF8'));
  result := private.note_review_replay(project_id,mutation_id,request_hash); if result is not null then return result; end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
  select * into review from public.note_reviews r where r.id = review_id and r.project_id = p.id;
  if review.id is null then raise exception 'Review unavailable' using errcode = '42501'; end if;
  if review.status <> 'open' then raise exception 'This review is closed' using errcode = '55000'; end if;
  if review.version <> expected_version then raise exception 'This shared review changed. Reload it before deciding.' using errcode = '40001'; end if;
  if private.project_role(p.id) = 'commenter' and (suggestion_id is null
    or coalesce(review.suggestion_authors ->> suggestion_id, review.created_by::text) is distinct from uid::text) then
    raise exception 'Only an editor can decide about another person’s suggestion' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(s.value order by s.ordinality),'[]') into selected
    from jsonb_array_elements((review.payload -> 'suggestions') || case decision when 'reject' then review.displaced else '[]'::jsonb end) with ordinality s
    where suggestion_id is null or s.value ->> 'id' = suggestion_id;
  if jsonb_array_length(selected) = 0 then raise exception 'This suggestion is no longer pending' using errcode = '22023'; end if;
  next_source := review.payload ->> 'base';
  if decision = 'accept' then
    select * into file from public.project_files f where f.id = review.file_id and f.project_id = p.id;
    if file.id is null or file.kind <> 'text' or file.path <> review.path or file.version <> review.base_version or file.content <> next_source then
      raise exception 'The saved note changed or moved. Keep the review for recovery.' using errcode = '40001'; end if;
    next_source := private.note_review_apply(next_source,selected);
  end if;
  for item in select jsonb_array_elements(review.payload -> 'suggestions') loop
    if exists(select 1 from jsonb_array_elements(selected) s where s ->> 'id' = item ->> 'id') then continue; end if;
    if decision = 'accept' then
      select coalesce(sum(private.note_review_utf16_length(s ->> 'insert') - ((s ->> 'to')::integer - (s ->> 'from')::integer)),0)::integer into shift
        from jsonb_array_elements(selected) s where (s ->> 'to')::integer <= (item ->> 'from')::integer;
      item := item || jsonb_build_object('from',(item ->> 'from')::integer + shift,'to',(item ->> 'to')::integer + shift);
    end if;
    remaining := remaining || jsonb_build_array(item);
  end loop;
  select coalesce(jsonb_agg(d.value order by d.ordinality),'[]') into next_displaced from jsonb_array_elements(review.displaced) with ordinality d
    where not exists(select 1 from jsonb_array_elements(selected) s where s ->> 'id' = d.value ->> 'id');
  next_payload := review.payload || jsonb_build_object('base',next_source,'suggestions',remaining);
  perform private.note_review_payload_source(next_payload);
  if decision = 'accept' then
    saved := private.save_files(p.id,mutation_id,jsonb_build_array(jsonb_build_object('op','put','path',file.path,'base_version',file.version,'content',next_source)));
    if saved ->> 'status' <> 'saved' then raise exception 'The saved note changed before acceptance' using errcode = '40001'; end if;
    file.version := (saved #>> '{changes,0,version}')::bigint;
    update public.file_versions v set origin = 'review' where v.file_id = file.id and v.version = file.version;
    file_result := jsonb_build_object('id',file.id,'path',file.path,'version',file.version,'content',next_source);
  else update public.projects set revision = revision + 1, updated_at = now() where id = p.id; end if;
  update public.note_reviews r set payload = next_payload, displaced = next_displaced, base_version = case when decision = 'accept' then file.version else r.base_version end,
    version = r.version + 1, updated_by = uid, updated_at = now() where r.id = review.id returning * into review;
  result := jsonb_build_object('review',to_jsonb(review),'file',file_result);
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,selected,result)
    values(p.id,review.id,mutation_id,uid,decision,request_hash,selected,private.note_review_compact_result(result));
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.finish_note_review (
  project_id       uuid,
  review_id        uuid,
  expected_version bigint,
  mutation_id      uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare uid uuid := private.require_user(); p public.projects; review public.note_reviews; request_hash bytea; result jsonb; lost jsonb;
begin
  perform private.check_limit('saves_per_minute');
  if review_id is null or expected_version is null or mutation_id is null then raise exception 'Review identifiers and version are required' using errcode = '22023'; end if;
  p := private.lock_project_for_edit(project_id,true);
  request_hash := sha256(convert_to(jsonb_build_array('finish',project_id,review_id,expected_version)::text,'UTF8'));
  result := private.note_review_replay(project_id,mutation_id,request_hash); if result is not null then return result; end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
  select * into review from public.note_reviews r where r.id = review_id and r.project_id = p.id;
  if review.id is null then raise exception 'Review unavailable' using errcode = '42501'; end if;
  if review.status <> 'open' then raise exception 'This review is closed' using errcode = '55000'; end if;
  if review.version <> expected_version then raise exception 'This shared review changed. Reload it before finishing.' using errcode = '40001'; end if;
  lost := review.displaced;
  if jsonb_array_length(review.payload -> 'suggestions') <> 0 or jsonb_array_length(lost) <> 0 and private.is_live(p.id, review.file_id) then
    raise exception 'Accept or reject the remaining suggestions first' using errcode = '22023'; end if;
  update public.note_reviews r set displaced = '[]', status = 'closed', closed_at = now(), version = r.version + 1, updated_by = uid, updated_at = now() where r.id = review.id returning * into review;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id;
  result := jsonb_build_object('review',to_jsonb(review));
  -- Once live editing is off, an app from before cannot show suggestions without a place and would never get out of the review. Their words stay in this decision.
  if jsonb_array_length(lost) <> 0 then
    insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,selected,result)
      values(p.id,review.id,gen_random_uuid(),uid,'reject',request_hash,lost,private.note_review_compact_result(result));
  end if;
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,result)
    values(p.id,review.id,mutation_id,uid,'finish',request_hash,private.note_review_compact_result(result));
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.get_note_review (
  project_id     uuid,
  file_id        uuid,
  suggestion_ids text[] DEFAULT NULL::text[]
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare review public.note_reviews; result jsonb;
begin
  perform private.require_user();
  if private.project_role(get_note_review.project_id) is null then raise exception 'Project unavailable' using errcode = '42501'; end if;
  select * into review from public.note_reviews r where r.project_id = get_note_review.project_id and r.file_id = get_note_review.file_id
    order by (r.status = 'open') desc, r.created_at desc, r.id desc limit 1;
  result := jsonb_build_object('review', case when review.id is null then null else to_jsonb(review) end);
  if suggestion_ids is null then return result; end if;
  if cardinality(suggestion_ids) > 512 then raise exception 'Ask about at most 512 suggestions' using errcode = '22023'; end if;
  return result || jsonb_build_object('decided', (
    select coalesce(jsonb_agg(jsonb_build_object('id', s.value -> 'id', 'action', d.action, 'expected', s.value -> 'expected', 'insert', s.value -> 'insert') order by d.id), '[]'::jsonb)
    from public.note_reviews r
    join public.note_review_decisions d on d.review_id = r.id and d.action in ('accept','reject')
    cross join lateral jsonb_array_elements(d.selected) s
    where r.project_id = get_note_review.project_id and r.file_id = get_note_review.file_id and s.value ->> 'id' = any (get_note_review.suggestion_ids)));
end;
$function$;

CREATE OR REPLACE FUNCTION private.hold_live_authors (
  project_id uuid,
  file_ids   uuid[]  DEFAULT NULL::uuid[],
  also       uuid    DEFAULT NULL::uuid,
  wait       boolean DEFAULT true
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  authors uuid[] := array(
    select u.actor_id
    from private.live_notes n
    join private.live_note_updates u on u.file_id = n.file_id and u.session_id = n.session_id and u.sequence > n.saved_sequence
    where n.project_id = hold_live_authors.project_id and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    select n.last_actor_id
    from private.live_notes n
    where n.project_id = hold_live_authors.project_id and n.sequence > n.saved_sequence
      and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    -- A version that takes newer text, or is kept as it is, and everyone who typed in it before.
    select w.user_id
    from private.live_notes n
    cross join lateral (
      select v.author_id as user_id from public.file_versions v where v.file_id = n.file_id and v.version = n.stretch_version
      union all
      select c.user_id from public.file_version_coauthors c where c.file_id = n.file_id and c.version = n.stretch_version
    ) w
    where n.project_id = hold_live_authors.project_id
      and (hold_live_authors.file_ids is null or n.file_id = any (hold_live_authors.file_ids))
    union
    select hold_live_authors.also
  );
begin
  if hold_live_authors.wait then
    perform 1 from auth.users u where u.id = any (authors) order by u.id for key share;
  else
    perform 1 from auth.users u where u.id = any (authors) order by u.id for key share nowait;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION private.is_live (
  project_id uuid,
  file_id    uuid
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select private.live_enabled(is_live.project_id) and exists (
    select 1 from private.live_notes n where n.file_id = is_live.file_id and n.project_id = is_live.project_id and n.seed_version is not null)
$function$;

CREATE OR REPLACE FUNCTION private.link_version (
  project_id uuid,
  file_id    uuid,
  version    bigint
)
  RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  found_version bigint;
begin
  select v.version into found_version
  from public.file_versions v
  where v.project_id = link_version.project_id and v.file_id = link_version.file_id
    and v.version >= link_version.version and coalesce(v.first_version, v.version) <= link_version.version
  order by v.version
  limit 1;
  if found_version is null then
    raise exception 'No such version of this file' using errcode = '22023';
  end if;
  if exists (select 1 from private.live_notes n where n.file_id = link_version.file_id and n.stretch_version = found_version) then
    perform private.hold_live_authors(link_version.project_id, array[link_version.file_id], (select auth.uid()));
    update private.live_notes n set stretch_version = null where n.file_id = link_version.file_id;
  end if;
  return found_version;
end;
$function$;

CREATE OR REPLACE FUNCTION private.list_agent_versions (
  project_id uuid,
  file_id    uuid
)
  RETURNS bigint[]
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects := private.agent_changes_project(list_agent_versions.project_id);
begin
  return (
    select coalesce(array_agg(v.version order by v.version desc), '{}')
    from public.file_versions v
    where v.file_id = list_agent_versions.file_id
      and v.project_id = p.id
      and v.agent_client_id is not null
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.rebase_note_review (
  project_id       uuid,
  review_id        uuid,
  user_id          uuid,
  expected_version bigint,
  base_version     bigint,
  suggestions      jsonb,
  displaced        jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects := private.lock_project_for_live(rebase_note_review.project_id, rebase_note_review.user_id, true);
  review public.note_reviews; file public.project_files; next_payload jsonb;
begin
  if p.owner_id <> rebase_note_review.user_id and exists (select 1 from public.project_members m
    where m.project_id = p.id and m.user_id = rebase_note_review.user_id and m.role = 'viewer') then
    raise exception 'Suggesting needs commenter access' using errcode = '42501'; end if;
  select * into review from public.note_reviews r where r.id = rebase_note_review.review_id and r.project_id = p.id;
  select * into file from public.project_files f where f.id = review.file_id and f.project_id = p.id;
  if file.id is null or not private.is_live_note(file.path, file.kind) then raise exception 'Review unavailable' using errcode = '42501'; end if;
  if review.status <> 'open' then raise exception 'These suggestions changed. Look at them again.' using errcode = 'PT409', detail = 'live_review'; end if;
  -- Someone else, or an answer that was lost, moved it already.
  if review.base_version = file.version and review.path = file.path then return jsonb_build_object('status', 'applied', 'review', to_jsonb(review)); end if;
  if review.version <> rebase_note_review.expected_version then
    raise exception 'These suggestions changed. Look at them again.' using errcode = 'PT409', detail = 'live_review'; end if;
  if file.version <> rebase_note_review.base_version then return jsonb_build_object('status', 'retry'); end if;
  if private.suggestion_words(rebase_note_review.suggestions, rebase_note_review.displaced)
    is distinct from private.suggestion_words(review.payload -> 'suggestions', review.displaced) then
    raise exception 'Moving suggestions cannot change them' using errcode = '22023'; end if;
  next_payload := review.payload || jsonb_build_object('base', file.content, 'suggestions', rebase_note_review.suggestions);
  perform private.note_review_payload_source(next_payload);
  update public.note_reviews r set payload = next_payload, displaced = rebase_note_review.displaced, base_version = file.version, path = file.path,
    version = r.version + 1, updated_at = now() where r.id = review.id returning * into review;
  return jsonb_build_object('status', 'applied', 'review', to_jsonb(review));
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
  if reply_comment.file_version is not null then
    reply_comment.file_version := private.link_version(p.id, t.file_id, reply_comment.file_version);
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

CREATE OR REPLACE FUNCTION private.save_files (
  project_id  uuid,
  mutation_id uuid,
  changes     jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  -- The agent saving, from its token; null in the app.
  agent_client text := nullif((select auth.jwt()) ->> 'client_id', '');
  p public.projects;
  existing_receipt private.save_receipts;
  change_hash bytea;
  change jsonb;
  op text;
  change_path text;
  target_path text;
  base_version bigint;
  current_file public.project_files;
  saved_file public.project_files;
  old_bytes bigint;
  image public.image_assets;
  image_snapshot jsonb;
  byte_delta bigint := 0;
  touched text[] := '{}';
  added_file_paths text[] := '{}';
  added_paths text[] := '{}';
  collision text;
  conflict_list jsonb[] := '{}';
  applied jsonb[] := '{}';
  new_revision bigint;
  result jsonb;
  live boolean;
  unread boolean;
begin
  perform private.check_limit('saves_per_minute');
  if save_files.project_id is null or save_files.mutation_id is null then
    raise exception 'Project id and mutation id are required' using errcode = '22023';
  end if;
  if jsonb_typeof(save_files.changes) is distinct from 'array'
    or jsonb_array_length(save_files.changes) not between 1 and 4096 then
    raise exception 'Changes must be a list of 1 to 4096 items' using errcode = '22023';
  end if;

  -- Archived projects still answer retries of saves that already happened.
  p := private.lock_project_for_edit(save_files.project_id, true);

  change_hash := sha256(convert_to(save_files.changes::text, 'UTF8'));
  select * into existing_receipt
  from private.save_receipts r
  where r.project_id = p.id and r.mutation_id = save_files.mutation_id;
  if existing_receipt.mutation_id is not null then
    if existing_receipt.user_id <> uid or existing_receipt.payload_hash <> change_hash then
      raise exception 'This mutation id was already used for a different save' using errcode = '22023';
    end if;
    return existing_receipt.result;
  end if;

  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;

  if private.save_live_text(p.id, array(
    select n.file_id
    from private.live_notes n
    join public.project_files f on f.id = n.file_id
    where n.project_id = p.id and n.sequence > n.saved_sequence and exists (
      select 1 from jsonb_array_elements(save_files.changes) as c(item)
      where c.item ->> 'path' = f.path
        and (c.item ->> 'op' in ('put', 'asset', 'delete')
          or (c.item ->> 'op' = 'move' and (c.item ? 'content' or c.item ? 'asset_id')))
    )
  )) is not null then
    select * into p from public.projects where id = p.id;
  end if;
  live := private.live_enabled(p.id);
  new_revision := p.revision + 1;

  -- Validate every change and check versions before writing anything.
  for change in select value from jsonb_array_elements(save_files.changes) loop
    if jsonb_typeof(change) is distinct from 'object' then
      raise exception 'Each change must be an object' using errcode = '22023';
    end if;
    op := change ->> 'op';
    change_path := change ->> 'path';
    base_version := null;
    if op is null or op not in ('put', 'asset', 'delete', 'move', 'mkdir', 'rmdir') then
      raise exception 'Unknown change op: %', left(coalesce(op, '(missing)'), 50) using errcode = '22023';
    end if;
    if not private.is_valid_path(change_path) then
      raise exception 'Invalid path: %', left(coalesce(change_path, '(missing)'), 200) using errcode = '22023';
    end if;
    if change_path = any (touched) then
      raise exception 'A save can change each path only once: %', change_path using errcode = '22023';
    end if;
    touched := touched || change_path;

    if op in ('put', 'asset', 'delete', 'move') and coalesce(jsonb_typeof(change -> 'base_version'), 'null') <> 'null' then
      if jsonb_typeof(change -> 'base_version') <> 'number'
        or (change ->> 'base_version') !~ '^[1-9][0-9]{0,17}$' then
        raise exception 'base_version must be a positive whole number' using errcode = '22023';
      end if;
      base_version := (change ->> 'base_version')::bigint;
    end if;
    if op in ('delete', 'move') and base_version is null then
      raise exception '% needs base_version: %', op, change_path using errcode = '22023';
    end if;
    if op = 'put' and jsonb_typeof(change -> 'content') is distinct from 'string' then
      raise exception 'put needs string content: %', change_path using errcode = '22023';
    end if;
    if op = 'move' and change ? 'content' and jsonb_typeof(change -> 'content') <> 'string' then
      raise exception 'move content must be a string: %', change_path using errcode = '22023';
    end if;

    if op in ('put', 'asset', 'delete', 'move') then
      select * into current_file
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      -- A room of an earlier build whose text nobody has read yet (live_notes.sql)
      -- goes with the file, so its note stays until someone opens it.
      unread := (op in ('asset', 'delete') or change ? 'asset_id') and exists (
        select 1 from private.live_notes n where n.file_id = current_file.id and n.prepared_source is null and n.sequence > 0);
      if (base_version is null and current_file.id is not null)
        or (base_version is not null and current_file.version is distinct from base_version)
        or unread then
        conflict_list := conflict_list || jsonb_build_object(
          'path', change_path,
          'base_version', base_version,
          'current', case when current_file.id is null then null else jsonb_build_object(
            'id', current_file.id, 'version', current_file.version, 'content', current_file.content, 'kind', current_file.kind, 'asset_id', current_file.asset_id, 'asset', current_file.asset)
            || case when live and exists (select 1 from private.live_notes n where n.file_id = current_file.id)
              then '{"live": true}'::jsonb else '{}'::jsonb end end
        );
      end if;
    end if;

    if (op = 'put' or (op = 'move' and change ? 'content')) and current_file.kind = 'image' then
      raise exception 'Image files need an explicit image operation: %', change_path using errcode = '22023';
    end if;
    if op = 'asset' or (op = 'move' and change ? 'asset_id') then
      if op = 'move' and change ? 'content' then
        raise exception 'A move can carry text or an image reference, not both' using errcode = '22023';
      end if;
      if jsonb_typeof(change -> 'asset_id') is distinct from 'string' or (change ->> 'asset_id') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' then
        raise exception 'asset needs an image id' using errcode = '22023';
      end if;
      select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid for update;
      if image.project_id = p.id and image.created_by = uid and image.state <> 'committed' and image.expires_at <= now() then
        raise exception 'This image upload expired. Try again with a new image id.' using errcode = 'PT410';
      end if;
      if image.id is null or image.project_id <> p.id
        or (image.state <> 'committed' and (image.state <> 'ready' or image.created_by is distinct from uid or image.expires_at <= now())) then
        raise exception 'Image is not ready in this project' using errcode = '42501';
      end if;
    end if;

    if op = 'move' then
      target_path := change ->> 'to';
      if not private.is_valid_path(target_path) then
        raise exception 'Invalid path: %', left(coalesce(target_path, '(missing)'), 200) using errcode = '22023';
      end if;
      if target_path = any (touched) then
        raise exception 'A save can change each path only once: %', target_path using errcode = '22023';
      end if;
      touched := touched || target_path;
      select * into current_file
      from public.project_files f
      where f.project_id = p.id and f.path = target_path;
      if current_file.id is not null then
        conflict_list := conflict_list || jsonb_build_object(
          'path', target_path,
          'base_version', null,
          'current', jsonb_build_object(
            'id', current_file.id, 'version', current_file.version, 'content', current_file.content, 'kind', current_file.kind, 'asset_id', current_file.asset_id, 'asset', current_file.asset)
        );
      end if;
    end if;
  end loop;

  if cardinality(conflict_list) > 0 then
    if agent_client is not null then
      -- The agent has now read these versions, so they stay as they are.
      update private.live_notes n set stretch_version = null
      where n.stretch_version is not null
        and n.file_id in (select (c.item #>> '{current,id}')::uuid from unnest(conflict_list) as c(item));
    end if;
    return jsonb_build_object(
      'status', 'conflict',
      'project', jsonb_build_object('id', p.id, 'revision', p.revision),
      'conflicts', to_jsonb(conflict_list)
    );
  end if;

  -- Apply. Every changed file takes the new revision as its version.
  for change in select value from jsonb_array_elements(save_files.changes) loop
    op := change ->> 'op';
    change_path := change ->> 'path';

    if op in ('put', 'asset') then
      image_snapshot := null;
      if op = 'asset' then
        select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid;
        image_snapshot := jsonb_build_object('id', image.id, 'media_type', image.media_type,
          'byte_length', image.byte_length, 'width', image.width, 'height', image.height, 'sha256', image.sha256,
          'object_key', image.object_key, 'preview_key', image.preview_key, 'preview_type', image.preview_type, 'preview_byte_length', image.preview_byte_length);
        update public.image_assets a set state = 'committed', committed_at = coalesce(a.committed_at, now()) where a.id = image.id;
      end if;
      select case when f.kind = 'image' then (f.asset ->> 'byte_length')::bigint else octet_length(f.content) end into old_bytes
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      insert into public.project_files as f (project_id, path, content, kind, asset_id, asset, version, updated_by)
      values (p.id, change_path, case when op = 'asset' then '' else change ->> 'content' end,
        case when op = 'asset' then 'image' else 'text' end, case when op = 'asset' then image.id else null end, image_snapshot, new_revision, uid)
      on conflict on constraint project_files_project_path_key do update
        set content = excluded.content,
            kind = excluded.kind, asset_id = excluded.asset_id, asset = excluded.asset,
            version = excluded.version,
            updated_by = excluded.updated_by,
            updated_at = now()
      returning * into saved_file;
      byte_delta := byte_delta + case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end - coalesce(old_bytes, 0);
      if old_bytes is null then
        added_file_paths := added_file_paths || change_path;
        added_paths := added_paths || change_path;
      end if;
      if op = 'asset' then
        delete from private.live_notes n where n.file_id = saved_file.id;
      end if;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, saved_file.content, saved_file.kind, saved_file.asset_id, saved_file.asset, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'delete' then
      delete from public.project_files f
      where f.project_id = p.id and f.path = change_path
      returning * into saved_file;
      byte_delta := byte_delta - case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, deleted, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, null, saved_file.kind, saved_file.asset_id, saved_file.asset, true, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'move' then
      image_snapshot := null;
      if change ? 'asset_id' then
        select * into image from public.image_assets a where a.id = (change ->> 'asset_id')::uuid;
        image_snapshot := jsonb_build_object('id', image.id, 'media_type', image.media_type,
          'byte_length', image.byte_length, 'width', image.width, 'height', image.height, 'sha256', image.sha256,
          'object_key', image.object_key, 'preview_key', image.preview_key, 'preview_type', image.preview_type, 'preview_byte_length', image.preview_byte_length);
        update public.image_assets a set state = 'committed', committed_at = coalesce(a.committed_at, now()) where a.id = image.id;
      end if;
      target_path := change ->> 'to';
      select case when f.kind = 'image' then (f.asset ->> 'byte_length')::bigint else octet_length(f.content) end into old_bytes
      from public.project_files f
      where f.project_id = p.id and f.path = change_path;
      -- A move may also carry new content, so moving a file and rewriting
      -- its own content (for example a self-reference) is one change.
      update public.project_files f
      set path = target_path,
          content = case when image_snapshot is not null then '' else coalesce(change ->> 'content', f.content) end,
          kind = case when image_snapshot is not null then 'image' else f.kind end,
          asset_id = case when image_snapshot is not null then image.id else f.asset_id end,
          asset = coalesce(image_snapshot, f.asset),
          version = new_revision,
          updated_by = uid,
          updated_at = now()
      where f.project_id = p.id and f.path = change_path
      returning * into saved_file;
      byte_delta := byte_delta + case when saved_file.kind = 'image' then (saved_file.asset ->> 'byte_length')::bigint else octet_length(saved_file.content) end - old_bytes;
      added_file_paths := added_file_paths || target_path;
      added_paths := added_paths || target_path;
      if change ? 'asset_id' then
        delete from private.live_notes n where n.file_id = saved_file.id;
      elsif not change ? 'content' then
        -- The same text under a new name: nothing for the note's room to take in.
        update private.live_notes n set saved_version = new_revision
        where n.file_id = saved_file.id and n.saved_version = (change ->> 'base_version')::bigint;
      end if;
      insert into public.file_versions (file_id, version, project_id, path, content, kind, asset_id, asset, author_id, agent_client_id, mutation_id)
      values (saved_file.id, new_revision, p.id, saved_file.path, saved_file.content, saved_file.kind, saved_file.asset_id, saved_file.asset, uid, agent_client, save_files.mutation_id);
      applied := applied || jsonb_build_object(
        'op', op, 'path', change_path, 'to', target_path, 'id', saved_file.id, 'version', new_revision);

    elsif op = 'mkdir' then
      insert into public.project_folders (project_id, path)
      values (p.id, change_path)
      on conflict on constraint project_folders_pkey do nothing;
      added_paths := added_paths || change_path;
      applied := applied || jsonb_build_object('op', op, 'path', change_path);

    elsif op = 'rmdir' then
      -- Removes only the folder entry; files keep their paths.
      delete from public.project_folders d
      where d.project_id = p.id and d.path = change_path;
      applied := applied || jsonb_build_object('op', op, 'path', change_path);
    end if;
  end loop;

  -- A path is either a file or a folder, and a file cannot contain anything.
  select a.path into collision
  from unnest(added_paths) as a(path)
  where exists (
      -- a file sits where one of this path's folders should be
      select 1 from public.project_files f
      where f.project_id = p.id and f.path = any (private.path_ancestors(a.path))
    )
    or (
      -- a file and a folder share this path
      exists (select 1 from public.project_files f where f.project_id = p.id and f.path = a.path)
      and exists (select 1 from public.project_folders d where d.project_id = p.id and d.path = a.path)
    )
  limit 1;
  if collision is null then
    -- a new file already has files or folders below it
    select a.path into collision
    from unnest(added_file_paths) as a(path)
    where exists (
        select 1 from public.project_files f
        where f.project_id = p.id
          and f.path >= (a.path || '/') collate "C"
          and f.path < (a.path || '0') collate "C"
      )
      or exists (
        select 1 from public.project_folders d
        where d.project_id = p.id
          and d.path >= (a.path || '/') collate "C"
          and d.path < (a.path || '0') collate "C"
      )
    limit 1;
  end if;
  if collision is not null then
    raise exception 'Path is already used by a file or folder: %', collision
      using errcode = '23505', detail = collision;
  end if;

  if (select count(*) from public.project_files f where f.project_id = p.id) > 4096
    or (select count(*) from public.project_folders d where d.project_id = p.id) > 4096 then
    raise exception 'A project can hold at most 4096 files and 4096 folders' using errcode = '54000';
  end if;
  if p.content_bytes + byte_delta > 67108864 then
    raise exception 'A project can hold at most 64 MiB of files' using errcode = '54000';
  end if;

  update public.projects
  set revision = new_revision,
      content_bytes = content_bytes + byte_delta,
      updated_at = now()
  where id = p.id;

  -- People with one of these notes open live take the change in now.
  perform realtime.send(jsonb_build_object('version', new_revision), 'changed', 'live:' || n.file_id::text, true)
  from private.live_notes n
  where n.file_id in (select (a.item ->> 'id')::uuid from unnest(applied) as a(item));
  if agent_client is not null then
    perform private.show_agent_activity(array(
      select (a.item ->> 'id')::uuid from unnest(applied) as a(item) where a.item ->> 'op' in ('put', 'move')
    ), uid, agent_client);
  end if;

  result := jsonb_build_object(
    'status', 'saved',
    'project', jsonb_build_object('id', p.id, 'revision', new_revision),
    'changes', to_jsonb(applied)
  );

  insert into private.save_receipts (project_id, mutation_id, user_id, payload_hash, result)
  values (p.id, save_files.mutation_id, uid, change_hash, result);

  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_live_note (
  project_id uuid,
  file_id    uuid,
  chosen     boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_role text;
  current_version bigint;
  stays boolean := save_live_note.chosen or private.is_oauth_client();
begin
  perform private.require_user();
  caller_role := private.project_role(save_live_note.project_id);
  if caller_role in ('owner', 'editor') and exists (
    select 1 from private.live_notes n
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id
      and (n.sequence > n.saved_sequence and n.prepared_source is not null or stays and n.stretch_version is not null)
  ) then
    perform private.check_limit('saves_per_minute');
    -- An archived project has nothing left to save, but a version of it can still be read.
    perform private.lock_project_for_edit(save_live_note.project_id, true);
    perform private.save_live_text(save_live_note.project_id, array[save_live_note.file_id], case when save_live_note.chosen then 'save' else 'automatic' end);
    if save_live_note.chosen then
      -- The text can have saved itself just before.
      update public.file_versions v set origin = 'save'
      from private.live_notes n
      join public.project_files f on f.id = n.file_id
      where n.file_id = save_live_note.file_id and v.file_id = n.file_id and v.version = n.stretch_version and v.version = f.version;
    end if;
    if stays then
      update private.live_notes n set stretch_version = null
      where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id;
    end if;
  elsif caller_role in ('commenter', 'viewer') and private.is_oauth_client() and exists (
    select 1 from private.live_notes n
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id and n.stretch_version is not null
  ) then
    perform private.check_limit('saves_per_minute');
    perform 1 from public.projects p where p.id = save_live_note.project_id for update;
    perform private.hold_live_authors(save_live_note.project_id, array[save_live_note.file_id], (select auth.uid()));
    update private.live_notes n set stretch_version = null
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id;
  end if;
  select f.version into current_version from public.project_files f
  where f.id = save_live_note.file_id and f.project_id = save_live_note.project_id and caller_role is not null;
  if current_version is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  return jsonb_build_object('status', 'saved', 'version', current_version);
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_live_text (
  project_id     uuid,
  file_ids       uuid[] DEFAULT NULL::uuid[],
  origin         text   DEFAULT 'automatic'::text,
  origin_version bigint DEFAULT NULL::bigint
)
  RETURNS bigint
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  room private.live_notes;
  file public.project_files;
  last_change private.live_note_updates;
  base text;
  new_revision bigint;
  room_version bigint;
  growth bigint;
  newest public.file_versions;
  author uuid;
  -- What people typed, not an agent's edit, a restore or an accepted suggestion.
  typed boolean;
  -- It goes into the newest version, whose writers so far are these.
  continues boolean;
  writers uuid[];
  saved boolean;
begin
  perform private.hold_live_authors(save_live_text.project_id, save_live_text.file_ids);
  for room in
    select n.* from private.live_notes n
    where n.project_id = save_live_text.project_id
      and n.sequence > n.saved_sequence
      and n.prepared_source is not null
      and (save_live_text.file_ids is null or n.file_id = any (save_live_text.file_ids))
    order by n.file_id
    for update
  loop
    select * into file from public.project_files f where f.id = room.file_id;
    base := file.content;
    if file.version <> room.saved_version then
      select v.content into base from public.file_versions v
      where v.file_id = room.file_id and v.version = room.saved_version;
    end if;
    -- The project's size already counts typed text, but not in an earlier build's room.
    growth := case when room.seed_version is null then 0
      else octet_length(coalesce(base, '')) - octet_length(room.prepared_source) end;
    room_version := case when room.prepared_source = file.content then file.version else room.saved_version end;
    saved := room.prepared_source <> file.content and room.prepared_source is distinct from base;
    typed := save_live_text.origin in ('automatic', 'save') and room.last_agent_client_id is null;
    continues := false;

    if saved then
      if new_revision is null then
        -- Heard by the project's change signal (change_signals.sql).
        perform set_config('app.quiet_save', case when typed then 'on' else '' end, true);
        update public.projects p set revision = p.revision + 1, updated_at = now()
        where p.id = room.project_id
        returning p.revision into new_revision;
        perform set_config('app.quiet_save', '', true);
      end if;
      select * into last_change from private.live_note_updates u
      where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence = room.sequence;
      author := coalesce(room.last_actor_id, last_change.actor_id);
      writers := '{}';
      if typed and room.stretch_version = file.version and room.stretch_removed < 100 then
        select * into newest from public.file_versions v where v.file_id = room.file_id and v.version = file.version;
        continues := private.continues_stretch(newest.started_at, newest.created_at, greatest(now(), newest.created_at));
      end if;
      if continues then
        writers := newest.author_id || array(
          select c.user_id from public.file_version_coauthors c where c.file_id = room.file_id and c.version = newest.version order by c.place);
        delete from public.file_version_coauthors c where c.file_id = room.file_id and c.version = newest.version;
        update public.file_versions v
        set version = new_revision, first_version = coalesce(v.first_version, v.version), content = room.prepared_source,
            author_id = author, mutation_id = coalesce(last_change.mutation_id, gen_random_uuid()), origin = save_live_text.origin,
            -- A transaction that waited for the project began before the one it waited for.
            created_at = greatest(now(), v.created_at)
        where v.file_id = room.file_id and v.version = newest.version;
      else
        insert into public.file_versions (file_id, version, project_id, path, content, author_id, agent_client_id, mutation_id, origin, origin_version, started_at)
        values (room.file_id, new_revision, room.project_id, file.path, room.prepared_source, author, room.last_agent_client_id,
          coalesce(last_change.mutation_id, gen_random_uuid()),
          case when save_live_text.origin = 'automatic' and not typed then 'save' else save_live_text.origin end, save_live_text.origin_version,
          case when typed then least(now(), (
            select min(u.created_at) from private.live_note_updates u
            where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence)) end);
      end if;
      insert into public.file_version_coauthors (file_id, version, place, project_id, user_id)
      select room.file_id, new_revision, row_number() over (order by w.before, w.place), room.project_id, w.user_id
      from (
        select false as before, -max(u.sequence) as place, u.actor_id as user_id
        from private.live_note_updates u
        where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence
          and u.actor_id is not null
        group by u.actor_id
        union all
        select true, e.place, e.user_id
        from unnest(writers) with ordinality as e(user_id, place)
        where not exists (
          select 1 from private.live_note_updates u
          where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence
            and u.actor_id = e.user_id)
      ) w
      where w.user_id is distinct from author;
      if file.version = room.saved_version then
        room_version := new_revision;
        growth := growth + octet_length(room.prepared_source) - octet_length(file.content);
        update public.project_files f
        set content = room.prepared_source, version = new_revision, updated_by = author, updated_at = now()
        where f.id = room.file_id;
      else
        -- The file moved on without this text. Only an earlier build's room can
        -- get here. The text goes into the history, and the file keeps its own.
        update public.projects p set revision = p.revision + 1 where p.id = room.project_id
        returning p.revision into new_revision;
        insert into public.file_versions (file_id, version, project_id, path, content, author_id, agent_client_id, mutation_id)
        select v.file_id, new_revision, v.project_id, v.path, v.content, v.author_id, v.agent_client_id, gen_random_uuid()
        from public.file_versions v where v.file_id = room.file_id and v.version = file.version;
        update public.project_files f set version = new_revision where f.id = room.file_id;
      end if;
    end if;

    if growth <> 0 then
      update public.projects p set content_bytes = p.content_bytes + growth where p.id = room.project_id;
    end if;
    if room.seed_version is null then
      delete from private.live_notes n where n.file_id = room.file_id;
    else
      update private.live_notes n
      set saved_version = room_version, saved_sequence = n.sequence, unsaved_since = null,
          stretch_version = case when not saved then n.stretch_version when typed and save_live_text.origin = 'automatic' then new_revision end,
          stretch_removed = case when saved and not continues then 0 else n.stretch_removed end
      where n.file_id = room.file_id;
    end if;
  end loop;
  return new_revision;
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_note_review (
  project_id       uuid,
  file_id          uuid,
  review_id        uuid,
  expected_version bigint,
  base_version     bigint,
  mutation_id      uuid,
  payload          jsonb
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user(); p public.projects; review public.note_reviews; file public.project_files;
  request_hash bytea; result jsonb; authors jsonb;
  live boolean;
  -- The review's own text can be older than the note then.
  follows boolean;
begin
  perform private.check_limit('saves_per_minute');
  if file_id is null or review_id is null or mutation_id is null or base_version is null then raise exception 'Review identifiers and saved version are required' using errcode = '22023'; end if;
  p := private.lock_project_for_comment(project_id, true);
  request_hash := sha256(convert_to(jsonb_build_array('save',project_id,file_id,review_id,expected_version,base_version,payload)::text, 'UTF8'));
  result := private.note_review_replay(project_id, mutation_id, request_hash); if result is not null then return result; end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
  perform private.note_review_payload_source(payload);
  select * into file from public.project_files f where f.project_id = p.id and f.id = save_note_review.file_id;
  live := private.is_live(p.id, file.id);
  follows := live and expected_version is not null;
  if file.id is null or file.kind <> 'text' or file.path !~* '\.mdx?$' or not follows and (file.version <> base_version or file.content <> payload ->> 'base') then
    raise exception 'The saved note changed or disappeared. Keep the review for recovery.' using errcode = '40001'; end if;
  select * into review from public.note_reviews r where r.id = review_id;
  if review.id is not null and (review.project_id <> p.id or review.file_id <> file.id) then
    raise exception 'Review unavailable' using errcode = '42501'; end if;
  -- A device that never heard that its suggestion arrived and was accepted could send it again, also after that review was finished.
  if live and exists (select 1 from public.note_review_decisions d join public.note_reviews r on r.id = d.review_id
    cross join lateral jsonb_array_elements(d.selected) decided join jsonb_array_elements(save_note_review.payload -> 'suggestions') s on s.value -> 'id' = decided.value -> 'id'
    where r.project_id = p.id and r.file_id = file.id and (d.action = 'accept' or d.action = 'reject' and d.review_id = save_note_review.review_id)) then
    raise exception 'A suggestion in this review was already decided. Reload it before saving.' using errcode = '40001'; end if;
  if expected_version is null then
    if review.id is not null or exists(select 1 from public.note_reviews r where r.project_id = p.id and r.file_id = file.id and r.status = 'open') then
      raise exception 'A shared review already exists. Reload it before saving.' using errcode = '40001'; end if;
    insert into public.note_reviews(id,project_id,file_id,path,base_version,payload,original_bundle,created_by,updated_by)
      values(review_id,p.id,file.id,file.path,file.version,payload,payload,uid,uid) returning * into review;
  else
    if review.id is null or review.project_id <> p.id or review.file_id <> file.id then raise exception 'Review unavailable' using errcode = '42501'; end if;
    if review.status <> 'open' then raise exception 'This review is closed' using errcode = '55000'; end if;
    if review.version <> expected_version or review.base_version <> base_version or not follows and review.path <> file.path or review.payload ->> 'base' <> payload ->> 'base'
      or exists (select 1 from jsonb_array_elements(review.displaced) d join jsonb_array_elements(payload -> 'suggestions') s on s.value -> 'id' = d.value -> 'id') then
      raise exception 'This shared review changed. Reload it before saving.' using errcode = '40001'; end if;
    -- All of them can lose their place, and no more than this many may be without one (suggestion_words).
    if jsonb_array_length(payload -> 'suggestions') + jsonb_array_length(review.displaced) > 256 then
      raise exception 'A review holds at most 256 suggestions' using errcode = '22023'; end if;
    if payload -> 'provenance' is distinct from review.payload -> 'provenance' then raise exception 'Original review provenance cannot change' using errcode = '22023'; end if;
    -- A commenter can contribute to a shared review and revise their own proposals.
    -- Decisions and edits to another person's proposal remain editor operations.
    if private.project_role(p.id) = 'commenter' and exists (
      select 1 from jsonb_array_elements(review.payload -> 'suggestions') previous
      where coalesce(review.suggestion_authors ->> (previous ->> 'id'), review.created_by::text) is distinct from uid::text
        and not exists (select 1 from jsonb_array_elements(payload -> 'suggestions') proposed where proposed = previous)
    ) then raise exception 'Only an editor can change another person’s suggestion' using errcode = '42501'; end if;
    -- Existing rows predate this map and initially belong to the review creator.
    -- Carry authors for retained IDs and assign new IDs to the authenticated caller.
    select coalesce(jsonb_object_agg(next_item ->> 'id', case when prior_item is null then to_jsonb(uid)
      else coalesce(review.suggestion_authors -> (next_item ->> 'id'), to_jsonb(review.created_by), 'null'::jsonb) end), '{}'::jsonb)
    into authors from jsonb_array_elements(payload -> 'suggestions') next_item
      left join jsonb_array_elements(review.payload -> 'suggestions') prior_item on prior_item ->> 'id' = next_item ->> 'id';
    select authors || coalesce(jsonb_object_agg(d.value ->> 'id', coalesce(review.suggestion_authors -> (d.value ->> 'id'), to_jsonb(review.created_by), 'null'::jsonb)), '{}'::jsonb)
    into authors from jsonb_array_elements(review.displaced) d;
    update public.note_reviews r set suggestion_authors = authors, payload = save_note_review.payload, version = r.version + 1, updated_by = uid, updated_at = now()
      where r.id = review.id returning * into review;
  end if;
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id;
  result := jsonb_build_object('review', to_jsonb(review));
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,result)
    values(p.id,review.id,mutation_id,uid,'save',request_hash,private.note_review_compact_result(result));
  return result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.suggestion_words (
  suggestions jsonb,
  displaced   jsonb,
  except_ids  text[] DEFAULT '{}'::text[]
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SET search_path TO ''
  AS $function$
declare item jsonb;
begin
  if jsonb_typeof(suggestions) is distinct from 'array' or jsonb_typeof(displaced) is distinct from 'array' or jsonb_array_length(displaced) > 256 then
    raise exception 'Invalid or too many suggestions' using errcode = '22023'; end if;
  for item in select jsonb_array_elements(displaced) loop
    perform private.note_review_keys(item, array['id','expected','insert','before','after'], array['sourceIds','edited']);
    perform private.note_review_string(item -> 'before', 32); perform private.note_review_string(item -> 'after', 32);
  end loop;
  return (
    select coalesce(jsonb_agg(s.words order by s.words ->> 'id'), '[]'::jsonb)
    from (
      select value - array['from','to'] as words from jsonb_array_elements(suggestions)
      union all
      select value - array['before','after'] from jsonb_array_elements(displaced)
    ) s
    where not coalesce(s.words ->> 'id' = any (except_ids), false)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.accept_live_suggestions (
  project_id        uuid,
  file_id           uuid,
  session_id        uuid,
  user_id           uuid,
  agent_client_id   text,
  expected_sequence bigint,
  mutation_id       uuid,
  request_hash      text,
  label             text,
  update_data       text,
  source            text,
  client_ids        bigint[],
  review_id         uuid,
  expected_version  bigint,
  suggestion_ids    text[],
  suggestions       jsonb,
  displaced         jsonb,
  snapshot          text     DEFAULT NULL::text,
  removed           integer  DEFAULT 0
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.accept_live_suggestions(project_id, file_id, session_id, user_id, agent_client_id, expected_sequence, mutation_id, request_hash, label, update_data, source,
    client_ids, review_id, expected_version, suggestion_ids, suggestions, displaced, snapshot, removed) $function$;

REVOKE ALL
  ON FUNCTION "public"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.append_live_note (
  project_id        uuid,
  file_id           uuid,
  session_id        uuid,
  user_id           uuid,
  agent_client_id   text,
  expected_sequence bigint,
  mutation_id       uuid,
  request_hash      text,
  label             text,
  update_data       text,
  source            text,
  client_ids        bigint[],
  snapshot          text     DEFAULT NULL::text,
  take_in_version   bigint   DEFAULT NULL::bigint,
  removed           integer  DEFAULT 0,
  origin            text     DEFAULT NULL::text,
  origin_version    bigint   DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.append_live_note(project_id, file_id, session_id, user_id, agent_client_id, expected_sequence, mutation_id,
    request_hash, label, update_data, source, client_ids, snapshot, take_in_version, removed, origin, origin_version)
$function$;

REVOKE ALL
  ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint)
  FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.get_note_review (
  project_id     uuid,
  file_id        uuid,
  suggestion_ids text[] DEFAULT NULL::text[]
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$ select private.get_note_review(project_id, file_id, suggestion_ids) $function$;

REVOKE ALL ON FUNCTION "public"."get_note_review"(uuid, uuid, text[]) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.list_agent_versions (
  project_id uuid,
  file_id    uuid
)
  RETURNS bigint[]
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select private.list_agent_versions(project_id, file_id)
$function$;

REVOKE ALL ON FUNCTION "public"."list_agent_versions"(uuid, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.rebase_note_review (
  project_id       uuid,
  review_id        uuid,
  user_id          uuid,
  expected_version bigint,
  base_version     bigint,
  suggestions      jsonb,
  displaced        jsonb
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.rebase_note_review(project_id, review_id, user_id, expected_version, base_version, suggestions, displaced) $function$;

REVOKE ALL ON FUNCTION "public"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.save_live_note (
  project_id uuid,
  file_id    uuid,
  chosen     boolean DEFAULT false
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.save_live_note(project_id, file_id, chosen)
$function$;

REVOKE ALL ON FUNCTION "public"."save_live_note"(uuid, uuid, boolean) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_stretch_removed_check" CHECK (((stretch_removed >= 0) AND (stretch_removed <= 100)));

ALTER TABLE "public"."file_versions"
  ADD CONSTRAINT "file_versions_origin"
    CHECK
    (((origin = ANY (ARRAY['save'::text, 'automatic'::text, 'restore'::text, 'revert'::text, 'review'::text])) AND ((origin = ANY (ARRAY['restore'::text, 'revert'::text])) =
    (origin_version IS NOT NULL))));

ALTER TABLE "public"."file_versions"
  ADD CONSTRAINT "file_versions_stretch" CHECK (((first_version >= 1) AND (first_version <= version) AND (started_at <= created_at)));

ALTER TABLE "public"."note_reviews"
  ADD CONSTRAINT "note_reviews_displaced_check" CHECK (((jsonb_typeof(displaced) = 'array'::text) AND (octet_length((displaced)::text) <= 4194304)));

REVOKE ALL
  ON FUNCTION "private"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION "private"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  TO "service_role";

REVOKE ALL ON FUNCTION "private"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint) FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION "private"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint)
  TO "service_role";

REVOKE ALL ON FUNCTION "private"."continues_stretch"(timestamp WITH time zone, timestamp WITH time zone, timestamp WITH time zone) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."get_note_review"(uuid, uuid, text[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."get_note_review"(uuid, uuid, text[]) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."is_live"(uuid, uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."link_version"(uuid, uuid, bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."list_agent_versions"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."list_agent_versions"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) TO "service_role";

REVOKE ALL ON FUNCTION "private"."save_live_note"(uuid, uuid, boolean) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."save_live_note"(uuid, uuid, boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."save_live_text"(uuid, uuid[], text, bigint) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."suggestion_words"(jsonb, jsonb, text[]) FROM PUBLIC;

REVOKE ALL
  ON FUNCTION "public"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  FROM "postgres";

GRANT EXECUTE
  ON FUNCTION "public"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  TO "postgres";

GRANT EXECUTE
  ON FUNCTION "public"."accept_live_suggestions"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], uuid, bigint, text[], jsonb, jsonb, text, integer)
  TO "service_role";

REVOKE ALL
  ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint)
  FROM "postgres";

GRANT EXECUTE
  ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint)
  TO "postgres";

GRANT EXECUTE
  ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint, integer, text, bigint)
  TO "service_role";

GRANT EXECUTE ON FUNCTION "public"."get_note_review"(uuid, uuid, text[]) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."get_note_review"(uuid, uuid, text[]) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."get_note_review"(uuid, uuid, text[]) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_agent_versions"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."list_agent_versions"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."list_agent_versions"(uuid, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."rebase_note_review"(uuid, uuid, uuid, bigint, bigint, jsonb, jsonb) TO "service_role";

GRANT EXECUTE ON FUNCTION "public"."save_live_note"(uuid, uuid, boolean) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."save_live_note"(uuid, uuid, boolean) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."save_live_note"(uuid, uuid, boolean) TO "postgres";

REVOKE ALL ("first_version") ON TABLE "public"."file_versions" FROM "authenticated";

GRANT SELECT ("first_version") ON TABLE "public"."file_versions" TO "authenticated";

REVOKE ALL ("origin_version") ON TABLE "public"."file_versions" FROM "authenticated";

GRANT SELECT ("origin_version") ON TABLE "public"."file_versions" TO "authenticated";

REVOKE ALL ("origin") ON TABLE "public"."file_versions" FROM "authenticated";

GRANT SELECT ("origin") ON TABLE "public"."file_versions" TO "authenticated";

REVOKE ALL ("started_at") ON TABLE "public"."file_versions" FROM "authenticated";

GRANT SELECT ("started_at") ON TABLE "public"."file_versions" TO "authenticated";
