SET local check_function_bodies = off;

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
  -- In a note people edit live, the other way to accept (accept_live_suggestions) refuses an agent. So does this one.
  if decision = 'accept' and private.is_oauth_client() and private.is_live(p.id, review.file_id) then
    raise exception 'Only a person can accept suggestions' using errcode = '42501'; end if;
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
