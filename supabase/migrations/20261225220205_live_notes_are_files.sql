SET local check_function_bodies = off;

REVOKE ALL ON TABLE "private"."live_note_presence" FROM "service_role";

REVOKE ALL ON TABLE "private"."live_note_updates" FROM "service_role";

REVOKE ALL ON TABLE "private"."live_notes" FROM "service_role";

DROP POLICY "Service reads live activity" ON "private"."live_note_presence";

DROP POLICY "Service reads live update receipts" ON "private"."live_note_updates";

DROP POLICY "Service reads validated live notes" ON "private"."live_notes";

DROP POLICY "People can receive live signals for readable notes" ON "realtime"."messages";

DROP INDEX "private"."live_notes_created_by_idx";

ALTER TABLE "private"."live_note_updates"
  DROP CONSTRAINT "live_note_updates_file_id_fkey";

ALTER TABLE "private"."live_note_updates"
  DROP CONSTRAINT "live_note_updates_file_id_session_id_mutation_id_key";

ALTER TABLE "private"."live_notes"
  DROP CONSTRAINT "live_notes_created_by_fkey";

DROP FUNCTION "private"."check_limit"(text);

DROP FUNCTION "private"."count_use"(uuid, text, integer, interval, text);

DROP FUNCTION "private"."live_editor"(uuid, uuid);

DROP FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, boolean, bigint, uuid, text, text, text, text);

DROP FUNCTION "public"."checkpoint_live_note"(uuid, uuid, uuid, bigint, boolean);

DROP FUNCTION "public"."prepare_live_note_checkpoint"(uuid, uuid, uuid, uuid, bigint, text);

DROP FUNCTION "public"."read_live_note"(uuid, uuid, bigint);

DROP FUNCTION "public"."read_live_note_presence"(uuid, uuid);

DROP FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, uuid, text);

DROP FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, bigint, text);

DROP FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, uuid, text);

ALTER TABLE "private"."live_note_presence"
  DROP COLUMN "session_id";

ALTER TABLE "private"."live_note_updates"
  DROP COLUMN "via_agent";

ALTER TABLE "private"."live_notes"
  DROP COLUMN "active";

ALTER TABLE "private"."live_notes"
  DROP COLUMN "created_by";

ALTER TABLE "private"."live_notes"
  DROP COLUMN "prepared_sequence";

CREATE TABLE "private"."live_note_clients" (
  "file_id"         uuid   NOT NULL,
  "client_id"       bigint NOT NULL,
  "actor_id"        uuid,
  "agent_client_id" text,
  CONSTRAINT "live_note_clients_pkey" PRIMARY KEY (file_id, client_id)
);

ALTER TABLE "private"."live_note_clients"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "private"."live_settings" (
  "id"      boolean NOT NULL DEFAULT true,
  "enabled" boolean NOT NULL DEFAULT false,
  "owners"  uuid[],
  CONSTRAINT "live_settings_one_row" CHECK (id),
  CONSTRAINT "live_settings_pkey" PRIMARY KEY (id)
);

ALTER TABLE "private"."live_settings"
  ENABLE ROW LEVEL SECURITY;

CREATE TABLE "public"."file_version_coauthors" (
  "file_id"    uuid    NOT NULL,
  "version"    bigint  NOT NULL,
  "place"      integer NOT NULL,
  "project_id" uuid    NOT NULL,
  "user_id"    uuid,
  CONSTRAINT "file_version_coauthors_pkey" PRIMARY KEY (file_id, VERSION, place),
  CONSTRAINT "file_version_coauthors_place_check" CHECK ((place > 0))
);

ALTER TABLE "public"."file_version_coauthors"
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."file_version_coauthors" FROM "anon";

ALTER TABLE "private"."live_note_updates"
  ADD COLUMN "agent_client_id" text;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "seed_version" bigint;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "saved_sequence" bigint NOT NULL DEFAULT 0;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "unsaved_since" timestamp WITH time zone;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "last_actor_id" uuid;

ALTER TABLE "private"."live_notes"
  ADD COLUMN "last_agent_client_id" text;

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
  take_in_version   bigint   DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  taking_in boolean := append_live_note.take_in_version is not null;
  saves boolean := append_live_note.agent_client_id is not null and append_live_note.take_in_version is null;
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
    perform private.count_limit(author, 'saves_per_minute', 1);
    -- What people typed is a version of its own before an agent changes it, so
    -- undoing the agent keeps it.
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
    perform private.save_live_text(p.id, array[room.file_id]);
    select n.saved_version into new_version from private.live_notes n where n.file_id = room.file_id;
    perform private.show_agent_activity(array[room.file_id], author, agent);
  end if;
  perform realtime.send(jsonb_build_object('session_id', room.session_id, 'sequence', next_sequence), 'changed', 'live:' || room.file_id::text, true);
  return jsonb_build_object('status', 'applied', 'sequence', next_sequence, 'version', new_version);
end;
$function$;

CREATE OR REPLACE FUNCTION private.can_hear_live_note (
  topic text
)
  RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  if can_hear_live_note.topic is null
    or can_hear_live_note.topic !~ '^live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (
    select 1 from public.project_files f
    where f.id = substr(can_hear_live_note.topic, 6)::uuid and private.project_role(f.project_id) is not null
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.check_limit (
  name   text,
  amount integer DEFAULT 1
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform private.count_limit(private.require_user(), check_limit.name, check_limit.amount);
end;
$function$;

CREATE OR REPLACE FUNCTION private.count_limit (
  user_id uuid,
  name    text,
  amount  integer
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  found_limit record;
begin
  select * into found_limit
  from private.limits() l
  where l.name = count_limit.name and l.window_length is not null;
  if not found then
    raise exception 'Unknown limit: %', count_limit.name using errcode = '22023';
  end if;
  perform private.count_use(count_limit.user_id, found_limit.name, found_limit.max_count, found_limit.window_length, found_limit.what,
    greatest(count_limit.amount, 0));
end;
$function$;

CREATE OR REPLACE FUNCTION private.count_use (
  user_id       uuid,
  name          text,
  max_count     integer,
  window_length interval,
  what          text,
  amount        integer  DEFAULT 1
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  this_window timestamptz := date_bin(count_use.window_length, now(), timestamptz '2000-01-01 00:00:00+00');
  counted private.limit_counters;
begin
  insert into private.limit_counters as c (user_id, name, window_start, uses)
  values (count_use.user_id, count_use.name, this_window, count_use.amount)
  on conflict on constraint limit_counters_pkey do update
    set uses = case when c.window_start >= excluded.window_start then c.uses + excluded.uses else excluded.uses end,
        window_start = greatest(c.window_start, excluded.window_start)
  returning * into counted;
  if counted.uses > count_use.max_count then
    raise exception 'You have reached the limit of % %. Try again in %.',
      count_use.max_count, count_use.what,
      private.limit_wait(counted.window_start + count_use.window_length - now())
      using errcode = 'PT429', detail = count_use.name;
  end if;
end;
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
  next_source text; shift integer; saved jsonb; file_result jsonb := null;
begin
  if review_id is null or mutation_id is null or expected_version is null or decision is null or decision not in ('accept','reject') then raise exception 'Invalid review decision' using errcode = '22023'; end if;
  -- The person's counter comes before the project, as in every function that saves
  -- (limits.sql). Accepting is counted below, by save_files.
  perform private.check_limit('saves_per_minute', case decision when 'accept' then 0 else 1 end);
  p := private.lock_project_for_edit(project_id, true);
  request_hash := sha256(convert_to(jsonb_build_array('decide',project_id,review_id,expected_version,decision,suggestion_id)::text,'UTF8'));
  result := private.note_review_replay(project_id,mutation_id,request_hash); if result is not null then return result; end if;
  if p.archived_at is not null then raise exception 'Project is archived' using errcode = '55000'; end if;
  select * into review from public.note_reviews r where r.id = review_id and r.project_id = p.id;
  if review.id is null then raise exception 'Review unavailable' using errcode = '42501'; end if;
  if review.status <> 'open' then raise exception 'This review is closed' using errcode = '55000'; end if;
  if review.version <> expected_version then raise exception 'This shared review changed. Reload it before deciding.' using errcode = '40001'; end if;
  select coalesce(jsonb_agg(s.value order by s.ordinality),'[]') into selected from jsonb_array_elements(review.payload -> 'suggestions') with ordinality s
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
  next_payload := review.payload || jsonb_build_object('base',next_source,'suggestions',remaining);
  perform private.note_review_payload_source(next_payload);
  if decision = 'accept' then
    saved := private.save_files(p.id,mutation_id,jsonb_build_array(jsonb_build_object('op','put','path',file.path,'base_version',file.version,'content',next_source)));
    if saved ->> 'status' <> 'saved' then raise exception 'The saved note changed before acceptance' using errcode = '40001'; end if;
    file.version := (saved #>> '{changes,0,version}')::bigint;
    file_result := jsonb_build_object('id',file.id,'path',file.path,'version',file.version,'content',next_source);
  else update public.projects set revision = revision + 1, updated_at = now() where id = p.id; end if;
  update public.note_reviews r set payload = next_payload, base_version = case when decision = 'accept' then file.version else r.base_version end,
    version = r.version + 1, updated_by = uid, updated_at = now() where r.id = review.id returning * into review;
  result := jsonb_build_object('review',to_jsonb(review),'file',file_result);
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,selected,result)
    values(p.id,review.id,mutation_id,uid,decision,request_hash,selected,private.note_review_compact_result(result));
  return result;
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

CREATE OR REPLACE FUNCTION private.is_live_note (
  path text,
  kind text
)
  RETURNS boolean
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  select kind = 'text' and path ~* '\.mdx?$' and path !~* '\.excalidraw\.md$'
$function$;

CREATE OR REPLACE FUNCTION private.limits()
  RETURNS TABLE (
    name          text,
    max_count     integer,
    window_length interval,
    what          text
  )
  LANGUAGE sql
  IMMUTABLE
  SET search_path TO ''
  AS $function$
  values
    ('projects_per_day', 100, interval '1 day', 'new projects a day'),
    ('projects', 1000, null, 'projects'),
    ('project_categories', 1000, null, 'categories, including archived categories'),
    ('projects_per_category', 10000, null, 'projects in a category'),
    ('active_project_categories', 128, null, 'active categories'),
    ('project_category_levels', 5, null, 'levels of categories'),
    ('category_changes_per_minute', 300, interval '1 minute', 'category changes a minute'),
    ('saves_per_minute', 300, interval '1 minute', 'saves a minute'),
    ('live_requests_per_minute', 900, interval '1 minute', 'live editing requests a minute'),
    ('live_presence_per_minute', 360, interval '1 minute', 'document activity updates a minute'),
    ('image_uploads_per_minute', 30, interval '1 minute', 'image uploads a minute'),
    ('searches_per_minute', 120, interval '1 minute', 'searches a minute'),
    ('tool_calls_per_minute', 300, interval '1 minute', 'agent tool calls a minute'),
    ('invitations_per_day', 50, interval '1 day', 'invitations a day'),
    ('comment_writes_per_minute', 120, interval '1 minute', 'comment changes a minute'),
    ('account_deletions_per_day', 5, interval '1 day', 'account deletion attempts a day')
$function$;

CREATE OR REPLACE FUNCTION private.live_actor_name (
  user_id uuid
)
  RETURNS text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select coalesce((select private.person_name(u.raw_user_meta_data, 'Member') from auth.users u where u.id = live_actor_name.user_id), 'Former member')
$function$;

CREATE OR REPLACE FUNCTION private.live_enabled (
  project_id uuid
)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
  select exists (
    select 1
    from private.live_settings s
    join public.projects p on p.id = live_enabled.project_id
    where s.enabled and (s.owners is null or p.owner_id = any (s.owners))
  )
$function$;

CREATE OR REPLACE FUNCTION private.lock_project_for_live (
  project_id uuid,
  user_id    uuid,
  any_member boolean DEFAULT false
)
  RETURNS public.projects
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects;
  member_role text;
begin
  select * into p from public.projects where id = lock_project_for_live.project_id for update;
  if p.owner_id = lock_project_for_live.user_id then
    member_role := 'owner';
  else
    select m.role into member_role
    from public.project_members m
    where m.project_id = p.id and m.user_id = lock_project_for_live.user_id and m.accepted_at is not null;
  end if;
  if member_role is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  if member_role not in ('owner', 'editor') and not lock_project_for_live.any_member then
    raise exception 'Changing this project needs editor access' using errcode = '42501';
  end if;
  if p.archived_at is not null then
    raise exception 'Project is archived' using errcode = '55000';
  end if;
  if not private.live_enabled(p.id) then
    raise exception 'Live editing is off for this project' using errcode = 'PT409', detail = 'live_off';
  end if;
  return p;
end;
$function$;

CREATE OR REPLACE FUNCTION private.read_live_note (
  project_id     uuid,
  file_id        uuid,
  since_session  uuid   DEFAULT NULL::uuid,
  since_sequence bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_role text;
  file public.project_files;
  room private.live_notes;
  earlier jsonb;
  enabled boolean;
  whole boolean;
  after_sequence bigint;
  operations jsonb;
  writers jsonb;
begin
  perform private.require_user();
  caller_role := private.project_role(read_live_note.project_id);
  if caller_role is null then
    raise exception 'Project unavailable' using errcode = '42501';
  end if;
  select * into file from public.project_files f
  where f.id = read_live_note.file_id and f.project_id = read_live_note.project_id;
  if file.id is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  enabled := private.live_enabled(file.project_id);
  if enabled then
    select * into room from private.live_notes n where n.file_id = file.id and n.seed_version is not null;
    select jsonb_build_object('earlier', jsonb_build_object(
      'session_id', n.session_id,
      'snapshot', n.snapshot,
      'updates', (select coalesce(jsonb_agg(u.update_data order by u.sequence), '[]'::jsonb) from private.live_note_updates u
        where u.file_id = n.file_id and u.session_id = n.session_id and u.sequence > n.snapshot_sequence and u.update_data is not null)
    )) into earlier
    from private.live_notes n
    where n.file_id = file.id and n.seed_version is null and n.prepared_source is null and n.sequence > 0;
  end if;
  if room.file_id is not null then
    whole := read_live_note.since_session is distinct from room.session_id
      or read_live_note.since_sequence is null
      or read_live_note.since_sequence < room.snapshot_sequence
      or read_live_note.since_sequence > room.sequence;
    after_sequence := case
      when not whole then read_live_note.since_sequence
      when read_live_note.since_session = room.session_id and read_live_note.since_sequence < room.snapshot_sequence
        then least(room.snapshot_sequence, greatest(read_live_note.since_sequence, room.sequence - 500))
      else room.snapshot_sequence
    end;
    select coalesce(jsonb_agg(jsonb_build_object(
      'sequence', u.sequence,
      'mutation_id', u.mutation_id,
      'update', u.update_data,
      'actor_id', u.actor_id,
      'actor_name', private.live_actor_name(u.actor_id),
      'via_agent', u.agent_client_id is not null,
      'agent_name', private.agent_name(u.agent_client_id),
      'label', u.label,
      'created_at', u.created_at
    ) order by u.sequence), '[]'::jsonb) into operations
    from private.live_note_updates u
    where u.file_id = room.file_id
      and u.session_id = room.session_id
      and u.sequence > after_sequence;
    if whole then
      select coalesce(jsonb_agg(jsonb_build_object(
        'actor_id', w.actor_id,
        'actor_name', private.live_actor_name(w.actor_id),
        'via_agent', w.agent_client_id is not null,
        'agent_name', private.agent_name(w.agent_client_id),
        'client_ids', w.client_ids
      )), '[]'::jsonb) into writers
      from (
        select c.actor_id, c.agent_client_id, jsonb_agg(c.client_id) as client_ids
        from private.live_note_clients c
        where c.file_id = room.file_id
        group by c.actor_id, c.agent_client_id
      ) w;
    end if;
  end if;
  return jsonb_build_object(
    'enabled', enabled,
    'can_edit', caller_role in ('owner', 'editor') and not exists (
      select 1 from public.projects p where p.id = file.project_id and p.archived_at is not null),
    'path', file.path,
    'version', file.version,
    'room', case when room.file_id is not null then jsonb_build_object(
      'session_id', room.session_id,
      'seed_version', room.seed_version,
      'sequence', room.sequence,
      'snapshot_sequence', room.snapshot_sequence,
      'snapshot', case when whole then room.snapshot end,
      'saved_version', room.saved_version,
      'saved_sequence', room.saved_sequence,
      'operations', operations,
      'writers', writers
    ) end
  ) || coalesce(earlier, '{}'::jsonb);
end;
$function$;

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
    'name', private.live_actor_name(l.actor_id),
    'via_agent', l.agent_client_id is not null,
    'agent_name', private.agent_name(l.agent_client_id),
    'editing', l.editing_until > now() and p.archived_at is null,
    'editing_until', l.editing_until,
    'expires_at', l.expires_at
  ) order by l.actor_id, l.peer_id), '[]'::jsonb) into peers
  from private.live_note_presence l
  where l.file_id = read_live_note_presence.file_id and l.expires_at > now()
    and (p.owner_id = l.actor_id or exists (
      select 1 from public.project_members m
      where m.project_id = p.id and m.user_id = l.actor_id and m.accepted_at is not null
    ));
  return peers;
end;
$function$;

CREATE OR REPLACE FUNCTION private.read_live_note_receipt (
  project_id   uuid,
  file_id      uuid,
  mutation_id  uuid,
  request_hash text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  uid uuid := private.require_user();
  receipt private.live_note_updates;
begin
  if private.project_role(read_live_note_receipt.project_id) is null or not exists (
    select 1 from public.project_files f
    where f.id = read_live_note_receipt.file_id and f.project_id = read_live_note_receipt.project_id
  ) then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  select * into receipt from private.live_note_updates u
  where u.file_id = read_live_note_receipt.file_id and u.mutation_id = read_live_note_receipt.mutation_id;
  if receipt.mutation_id is null then
    return null;
  end if;
  if receipt.actor_id is distinct from uid or receipt.request_hash <> read_live_note_receipt.request_hash then
    raise exception 'This mutation id was already used for a different change' using errcode = '22023';
  end if;
  return jsonb_build_object('status', 'applied', 'sequence', receipt.sequence, 'version', (
    select v.version from public.file_versions v
    where v.file_id = receipt.file_id and v.mutation_id = receipt.mutation_id
    order by v.version desc limit 1
  ));
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_earlier_live_note (
  project_id uuid,
  file_id    uuid,
  user_id    uuid,
  session_id uuid,
  source     text
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects := private.lock_project_for_live(save_earlier_live_note.project_id, save_earlier_live_note.user_id);
begin
  if save_earlier_live_note.source is null then
    raise exception 'The note''s text is required' using errcode = '22023';
  end if;
  perform private.hold_live_authors(p.id, array[save_earlier_live_note.file_id]);
  update private.live_notes n set prepared_source = save_earlier_live_note.source
  where n.file_id = save_earlier_live_note.file_id and n.project_id = p.id and n.session_id = save_earlier_live_note.session_id
    and n.seed_version is null and n.prepared_source is null and n.sequence > 0;
  if not found then
    return false;
  end if;
  perform private.save_live_text(p.id, array[save_earlier_live_note.file_id]);
  return true;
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
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  caller_role text;
  current_version bigint;
begin
  perform private.require_user();
  caller_role := private.project_role(save_live_note.project_id);
  if caller_role in ('owner', 'editor') and exists (
    select 1 from private.live_notes n
    where n.file_id = save_live_note.file_id and n.project_id = save_live_note.project_id
      and n.sequence > n.saved_sequence and n.prepared_source is not null
  ) then
    perform private.check_limit('saves_per_minute');
    perform private.lock_project_for_edit(save_live_note.project_id);
    perform private.save_live_text(save_live_note.project_id, array[save_live_note.file_id]);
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
  project_id uuid,
  file_ids   uuid[] DEFAULT NULL::uuid[]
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

    if room.prepared_source <> file.content and room.prepared_source is distinct from base then
      if new_revision is null then
        update public.projects p set revision = p.revision + 1, updated_at = now()
        where p.id = room.project_id
        returning p.revision into new_revision;
      end if;
      select * into last_change from private.live_note_updates u
      where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence = room.sequence;
      insert into public.file_versions (file_id, version, project_id, path, content, author_id, agent_client_id, mutation_id)
      values (room.file_id, new_revision, room.project_id, file.path, room.prepared_source,
        coalesce(room.last_actor_id, last_change.actor_id), room.last_agent_client_id, coalesce(last_change.mutation_id, gen_random_uuid()));
      insert into public.file_version_coauthors (file_id, version, place, project_id, user_id)
      select room.file_id, new_revision, row_number() over (order by max(u.sequence) desc), room.project_id, u.actor_id
      from private.live_note_updates u
      where u.file_id = room.file_id and u.session_id = room.session_id and u.sequence > room.saved_sequence and u.sequence <= room.sequence
        and u.actor_id is not null and u.actor_id is distinct from coalesce(room.last_actor_id, last_change.actor_id)
      group by u.actor_id;
      if file.version = room.saved_version then
        room_version := new_revision;
        growth := growth + octet_length(room.prepared_source) - octet_length(file.content);
        update public.project_files f
        set content = room.prepared_source, version = new_revision, updated_by = coalesce(room.last_actor_id, last_change.actor_id), updated_at = now()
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
      set saved_version = room_version, saved_sequence = n.sequence, unsaved_since = null
      where n.file_id = room.file_id;
    end if;
  end loop;
  return new_revision;
end;
$function$;

CREATE OR REPLACE FUNCTION private.set_project_archived (
  project_id uuid,
  archived   boolean
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects := private.lock_project_for_edit(set_project_archived.project_id, true);
begin
  if (p.archived_at is not null) is distinct from set_project_archived.archived then
    if set_project_archived.archived then
      -- What people are typing live becomes a version before the project stops changing.
      perform private.save_live_text(p.id);
    end if;
    update public.projects
    set archived_at = case when set_project_archived.archived then now() end,
        revision = revision + 1,
        updated_at = now()
    where id = p.id
    returning * into p;
  end if;
  return private.project_summary(p, private.project_role(p.id));
end;
$function$;

CREATE OR REPLACE FUNCTION private.show_agent_activity (
  file_ids        uuid[],
  user_id         uuid,
  agent_client_id text
)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.start_live_note (
  project_id        uuid,
  file_id           uuid,
  user_id           uuid,
  session_id        uuid,
  source            text,
  snapshot          text,
  replace_session   uuid   DEFAULT NULL::uuid,
  expected_sequence bigint DEFAULT NULL::bigint
)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  p public.projects := private.lock_project_for_live(start_live_note.project_id, start_live_note.user_id);
  file public.project_files;
  room private.live_notes;
begin
  select * into file from public.project_files f where f.id = start_live_note.file_id and f.project_id = p.id;
  if file.id is null then
    raise exception 'File unavailable' using errcode = '42501';
  end if;
  if not private.is_live_note(file.path, file.kind) then
    raise exception 'Live editing needs a Markdown or MDX note' using errcode = '22023';
  end if;
  perform private.hold_live_authors(p.id, array[file.id]);
  select * into room from private.live_notes n where n.file_id = file.id for update;
  if start_live_note.replace_session is null then
    if room.file_id is not null and room.seed_version is null then
      -- An earlier build's room goes as soon as its text is a version.
      perform private.save_live_text(p.id, array[file.id]);
      delete from private.live_notes n where n.file_id = file.id and n.sequence = 0;
      select * into room from private.live_notes n where n.file_id = file.id;
      select * into file from public.project_files f where f.id = file.id;
    end if;
    if room.file_id is not null then
      return false;
    end if;
  else
    if room.session_id is distinct from start_live_note.replace_session or room.sequence is distinct from start_live_note.expected_sequence then
      return false;
    end if;
    perform private.save_live_text(p.id, array[file.id]);
    select * into file from public.project_files f where f.id = file.id;
  end if;
  if file.content is distinct from start_live_note.source then
    return false;
  end if;
  delete from private.live_notes n where n.file_id = file.id;
  insert into private.live_notes (file_id, project_id, session_id, seed_version, snapshot, prepared_source, saved_version)
  values (file.id, p.id, start_live_note.session_id, file.version, start_live_note.snapshot, file.content, file.version);
  perform realtime.send(jsonb_build_object('session_id', start_live_note.session_id), 'changed', 'live:' || file.id::text, true);
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION private.sweep_live_notes()
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
declare
  due record;
begin
  for due in
    select n.project_id, array_agg(n.file_id) as file_ids
    from private.live_notes n
    where n.sequence > n.saved_sequence and n.prepared_source is not null
      and (n.updated_at < now() - interval '30 seconds' or n.unsaved_since < now() - interval '2 minutes')
    group by n.project_id
    order by min(n.updated_at)
    limit 100
  loop
    perform 1 from public.projects p where p.id = due.project_id for update skip locked;
    if found then
      begin
        perform private.hold_live_authors(due.project_id, due.file_ids, wait => false);
        perform private.save_live_text(due.project_id, due.file_ids);
      exception when lock_not_available then
        null;
      when others then
        raise warning 'Saving live notes in project % failed: %', due.project_id, sqlerrm;
      end;
    end if;
  end loop;

  -- Nothing below waits for a row someone else is changing, so it cannot block them.
  delete from private.live_note_presence p using (
    select o.file_id, o.actor_id, o.peer_id from private.live_note_presence o
    where o.expires_at < now() - interval '5 minutes'
    for update skip locked
  ) old
  where p.file_id = old.file_id and p.actor_id = old.actor_id and p.peer_id = old.peer_id;
  delete from private.live_note_updates u using (
    select o.file_id, o.session_id, o.sequence from private.live_note_updates o
    where o.created_at < now() - interval '30 days'
      -- A room still open keeps the updates its snapshot does not hold yet.
      and (o.update_data is null or not exists (
        select 1 from private.live_notes n where n.file_id = o.file_id and n.session_id = o.session_id))
    order by o.created_at
    limit 5000
    for update of o skip locked
  ) old
  where u.file_id = old.file_id and u.session_id = old.session_id and u.sequence = old.sequence;
  delete from private.live_notes n where n.file_id in (
    select o.file_id from private.live_notes o
    where o.sequence = o.saved_sequence and (o.updated_at < now() - interval '14 days' or o.seed_version is null)
    limit 200
    for update skip locked
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.touch_live_note_presence (
  project_id uuid,
  file_id    uuid,
  peer_id    uuid,
  activity   text DEFAULT 'viewing'::text
)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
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
$function$;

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
  take_in_version   bigint   DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.append_live_note(project_id, file_id, session_id, user_id, agent_client_id, expected_sequence, mutation_id,
    request_hash, label, update_data, source, client_ids, snapshot, take_in_version)
$function$;

REVOKE ALL ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.count_live_request (
  weight integer
)
  RETURNS void
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.check_limit('live_requests_per_minute', least(greatest(weight, 1), 1000))
$function$;

REVOKE ALL ON FUNCTION "public"."count_live_request"(integer) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.read_live_note (
  project_id     uuid,
  file_id        uuid,
  since_session  uuid   DEFAULT NULL::uuid,
  since_sequence bigint DEFAULT NULL::bigint
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select private.read_live_note(project_id, file_id, since_session, since_sequence)
$function$;

REVOKE ALL ON FUNCTION "public"."read_live_note"(uuid, uuid, uuid, bigint) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.read_live_note_presence (
  project_id uuid,
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select private.read_live_note_presence(project_id, file_id)
$function$;

REVOKE ALL ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.read_live_note_receipt (
  project_id   uuid,
  file_id      uuid,
  mutation_id  uuid,
  request_hash text
)
  RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path TO ''
  AS $function$
  select private.read_live_note_receipt(project_id, file_id, mutation_id, request_hash)
$function$;

REVOKE ALL ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, text) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.save_earlier_live_note (
  project_id uuid,
  file_id    uuid,
  user_id    uuid,
  session_id uuid,
  source     text
)
  RETURNS boolean
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.save_earlier_live_note(project_id, file_id, user_id, session_id, source)
$function$;

REVOKE ALL ON FUNCTION "public"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.save_live_note (
  project_id uuid,
  file_id    uuid
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.save_live_note(project_id, file_id)
$function$;

REVOKE ALL ON FUNCTION "public"."save_live_note"(uuid, uuid) FROM PUBLIC, "anon", "service_role";

CREATE OR REPLACE FUNCTION public.start_live_note (
  project_id        uuid,
  file_id           uuid,
  user_id           uuid,
  session_id        uuid,
  source            text,
  snapshot          text,
  replace_session   uuid   DEFAULT NULL::uuid,
  expected_sequence bigint DEFAULT NULL::bigint
)
  RETURNS boolean
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.start_live_note(project_id, file_id, user_id, session_id, source, snapshot, replace_session, expected_sequence)
$function$;

REVOKE ALL ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) FROM PUBLIC, "anon", "authenticated";

CREATE OR REPLACE FUNCTION public.touch_live_note_presence (
  project_id uuid,
  file_id    uuid,
  peer_id    uuid,
  activity   text DEFAULT 'viewing'::text
)
  RETURNS jsonb
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.touch_live_note_presence(project_id, file_id, peer_id, activity)
$function$;

REVOKE ALL ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, text) FROM PUBLIC, "anon", "service_role";

ALTER TABLE "private"."live_note_clients"
  ADD CONSTRAINT "live_note_clients_actor_id_fkey" FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE "private"."live_note_clients"
  ADD CONSTRAINT "live_note_clients_file_id_fkey" FOREIGN KEY (file_id) REFERENCES private.live_notes(file_id) ON DELETE CASCADE;

ALTER TABLE "private"."live_note_updates"
  ADD CONSTRAINT "live_note_updates_agent_client_id_check" CHECK ((char_length(agent_client_id) <= 255));

ALTER TABLE "private"."live_note_updates"
  ADD CONSTRAINT "live_note_updates_file_id_fkey" FOREIGN KEY (file_id) REFERENCES public.project_files(id) ON DELETE CASCADE;

ALTER TABLE "private"."live_note_updates"
  ADD CONSTRAINT "live_note_updates_mutation_key" UNIQUE (file_id, mutation_id);

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_check1" CHECK (((saved_sequence >= 0) AND (saved_sequence <= sequence)));

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_last_actor_id_fkey" FOREIGN KEY (last_actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_last_agent_client_id_check" CHECK ((char_length(last_agent_client_id) <= 255));

ALTER TABLE "private"."live_notes"
  ADD CONSTRAINT "live_notes_text_known" CHECK (((prepared_source IS NOT NULL) OR (seed_version IS NULL)));

ALTER TABLE "public"."file_version_coauthors"
  ADD CONSTRAINT "file_version_coauthors_file_id_version_fkey" FOREIGN KEY (file_id, VERSION) REFERENCES public.file_versions(file_id, VERSION) ON DELETE CASCADE;

ALTER TABLE "public"."file_version_coauthors"
  ADD CONSTRAINT "file_version_coauthors_project_id_fkey" FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE CASCADE;

ALTER TABLE "public"."file_version_coauthors"
  ADD CONSTRAINT "file_version_coauthors_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX live_note_clients_actor_idx ON private.live_note_clients USING btree (actor_id);

CREATE INDEX live_note_presence_expires_idx ON private.live_note_presence USING btree (expires_at);

CREATE INDEX live_note_updates_created_at_idx ON private.live_note_updates USING btree (created_at);

CREATE INDEX live_notes_last_actor_idx ON private.live_notes USING btree (last_actor_id);

CREATE INDEX live_notes_updated_at_idx ON private.live_notes USING btree (updated_at);

CREATE INDEX file_version_coauthors_project_id_idx ON public.file_version_coauthors USING btree (project_id);

CREATE INDEX file_version_coauthors_user_id_idx ON public.file_version_coauthors USING btree (user_id);

CREATE POLICY "Writers are available only through checked functions" ON "private"."live_note_clients"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "Presence is available only through checked functions" ON "private"."live_note_presence"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "Live changes are available only through checked functions" ON "private"."live_note_updates"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "Rooms are available only through checked functions" ON "private"."live_notes"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "The live editing switch is read only through checked functions" ON "private"."live_settings"
  FOR ALL
  TO "anon", "authenticated"
  USING (false)
  WITH CHECK (false);

CREATE POLICY "People can read who wrote file versions in their projects" ON "public"."file_version_coauthors"
  FOR SELECT
  TO "authenticated"
  USING ((project_id IN ( SELECT private.readable_project_ids() AS readable_project_ids)));

CREATE POLICY "People can receive live signals for readable notes" ON "realtime"."messages"
  FOR SELECT
  TO "authenticated"
  USING (((EXTENSION = 'broadcast'::text) AND ( SELECT private.can_hear_live_note(( SELECT realtime.topic() AS topic)) AS can_hear_live_note)));

REVOKE ALL ON FUNCTION "private"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) TO "service_role";

REVOKE ALL ON FUNCTION "private"."can_hear_live_note"(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."can_hear_live_note"(text) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."check_limit"(text, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."check_limit"(text, integer) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."count_limit"(uuid, text, integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."count_use"(uuid, text, integer, interval, text, integer) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."hold_live_authors"(uuid, uuid[], uuid, boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."is_live_note"(text, text) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."live_actor_name"(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."live_enabled"(uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."lock_project_for_live"(uuid, uuid, boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."read_live_note"(uuid, uuid, uuid, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."read_live_note"(uuid, uuid, uuid, bigint) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."read_live_note_presence"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."read_live_note_presence"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."read_live_note_receipt"(uuid, uuid, uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."read_live_note_receipt"(uuid, uuid, uuid, text) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) TO "service_role";

REVOKE ALL ON FUNCTION "private"."save_live_note"(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."save_live_note"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "private"."save_live_text"(uuid, uuid[]) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."show_agent_activity"(uuid[], uuid, text) FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) TO "service_role";

REVOKE ALL ON FUNCTION "private"."sweep_live_notes"() FROM PUBLIC;

REVOKE ALL ON FUNCTION "private"."touch_live_note_presence"(uuid, uuid, uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."touch_live_note_presence"(uuid, uuid, uuid, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."append_live_note"(uuid, uuid, uuid, uuid, text, bigint, uuid, text, text, text, text, bigint[], text, bigint) TO "service_role";

GRANT EXECUTE ON FUNCTION "public"."count_live_request"(integer) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."count_live_request"(integer) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."count_live_request"(integer) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note"(uuid, uuid, uuid, bigint) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."read_live_note"(uuid, uuid, uuid, bigint) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note"(uuid, uuid, uuid, bigint) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_presence"(uuid, uuid) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."read_live_note_receipt"(uuid, uuid, uuid, text) TO "postgres";

REVOKE ALL ON FUNCTION "public"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."save_earlier_live_note"(uuid, uuid, uuid, uuid, text) TO "service_role";

GRANT EXECUTE ON FUNCTION "public"."save_live_note"(uuid, uuid) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."save_live_note"(uuid, uuid) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."save_live_note"(uuid, uuid) TO "postgres";

REVOKE ALL ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) TO "postgres";

GRANT EXECUTE ON FUNCTION "public"."start_live_note"(uuid, uuid, uuid, uuid, text, text, uuid, bigint) TO "service_role";

GRANT EXECUTE ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, text) TO "authenticated";

REVOKE ALL ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, text) FROM "postgres";

GRANT EXECUTE ON FUNCTION "public"."touch_live_note_presence"(uuid, uuid, uuid, text) TO "postgres";

REVOKE ALL ON TABLE "public"."file_version_coauthors" FROM "authenticated";

GRANT SELECT ON TABLE "public"."file_version_coauthors" TO "authenticated";

REVOKE ALL ON TABLE "public"."file_version_coauthors" FROM "postgres";

GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."file_version_coauthors" TO "postgres";

REVOKE ALL ON TABLE "public"."file_version_coauthors" FROM "service_role";

GRANT MAINTAIN, REFERENCES, TRIGGER, TRUNCATE ON TABLE "public"."file_version_coauthors" TO "service_role";

SELECT cron.schedule_in_database('sweep-live-notes', '* * * * *', 'select private.sweep_live_notes()', 'postgres', NULL, true);
