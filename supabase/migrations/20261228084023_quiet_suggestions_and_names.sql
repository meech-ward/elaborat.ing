SET local check_function_bodies = off;

CREATE OR REPLACE FUNCTION private.broadcast_project_change()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
  AS $function$
begin
  perform realtime.send(
    jsonb_build_object('revision', new.revision)
      || case current_setting('app.quiet_save', true)
        when 'on' then '{"quiet": true}'::jsonb when 'suggestions' then '{"quiet": "suggestions"}'::jsonb else '{}'::jsonb end,
    'changed',
    'project:' || new.id::text,
    true
  );
  return null;
end;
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
  select coalesce((select private.person_name(u.raw_user_meta_data, u.email::text) from auth.users u where u.id = live_actor_name.user_id), 'Former member')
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
  -- Someone who suggests stores every few seconds, and nobody has to pull the project's files for that (change_signals.sql).
  perform set_config('app.quiet_save', 'suggestions', true);
  update public.projects set revision = revision + 1, updated_at = now() where id = p.id;
  perform set_config('app.quiet_save', '', true);
  result := jsonb_build_object('review', to_jsonb(review));
  insert into public.note_review_decisions(project_id,review_id,mutation_id,actor_id,action,request_hash,result)
    values(p.id,review.id,mutation_id,uid,'save',request_hash,private.note_review_compact_result(result));
  return result;
end;
$function$;
