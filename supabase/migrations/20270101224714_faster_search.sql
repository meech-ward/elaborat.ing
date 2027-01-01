SET local check_function_bodies = off;

-- Written by hand: reading a vector loads pgvector in this session, which
-- defines hnsw.iterative_scan and hnsw.ef_search. Until then they are unknown
-- parameters, and only a superuser may set one in a function, which the role
-- running `supabase db push` is not.
SELECT '[0]'::extensions.vector;

CREATE OR REPLACE FUNCTION private.search_passages (
  query_text        text,
  query_embedding   extensions.vector,
  wanted            integer,
  filter_project_id uuid              DEFAULT NULL::uuid,
  compare_up_to     integer           DEFAULT 5000
)
  RETURNS TABLE (
    id           bigint,
    text_rank    bigint,
    meaning_rank bigint
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  ROWS 60
  SET search_path TO ''
  SET plan_cache_mode TO 'force_custom_plan'
  SET "hnsw.iterative_scan" TO 'relaxed_order'
  SET "hnsw.ef_search" TO '400'
  AS $function$
declare
  words tsquery := websearch_to_tsquery('english', query_text);
  project_ids uuid[] := array(
    select readable.project_id
    from private.readable_project_ids() as readable (project_id)
    where filter_project_id is null or readable.project_id = filter_project_id
  );
  nearest bigint[];
begin
  if exists (
    select from public.file_passages p where p.project_id = any (project_ids) offset compare_up_to
  ) then
    -- The index returns them slightly out of order.
    nearest := array(
      select found.id
      from (
        select p.id, p.embedding operator(extensions.<#>) query_embedding as distance
        from public.file_passages p
        where p.project_id = any (project_ids)
        order by p.embedding operator(extensions.<#>) query_embedding
        limit wanted
      ) as found
      order by found.distance, found.id
    );
  else
    -- Materialized, so that every distance is worked out before they are put in
    -- order, without the index.
    nearest := array(
      with compared as materialized (
        select p.id, p.embedding operator(extensions.<#>) query_embedding as distance
        from public.file_passages p
        where p.project_id = any (project_ids)
      )
      select compared.id from compared order by compared.distance, compared.id limit wanted
    );
  end if;

  return query
  with full_text as (
    select
      p.id,
      row_number() over (order by ts_rank_cd(p.fts, words) desc, p.id) as rank_ix
    from public.file_passages p
    where p.fts @@ words
      and p.project_id = any (project_ids)
    order by rank_ix
    limit wanted
  )
  select coalesce(full_text.id, semantic.id), full_text.rank_ix, semantic.rank_ix
  from full_text
  full outer join unnest(nearest) with ordinality as semantic (id, rank_ix) on full_text.id = semantic.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.hybrid_search (
  query_text        text,
  query_embedding   extensions.vector,
  match_count       integer,
  full_text_weight  double precision  DEFAULT 1,
  semantic_weight   double precision  DEFAULT 1,
  rrf_k             integer           DEFAULT 50,
  filter_project_id uuid              DEFAULT NULL::uuid
)
  RETURNS TABLE (
    passage_id   bigint,
    project_id   uuid,
    file_id      uuid,
    path         text,
    headings     text,
    content      text,
    start_offset integer,
    end_offset   integer,
    score        double precision
  )
  LANGUAGE sql
  SET search_path TO ''
  AS $function$
  select private.check_limit('searches_per_minute');

  select
    p.id,
    p.project_id,
    p.file_id,
    f.path,
    p.headings,
    p.content,
    p.start_offset,
    p.end_offset,
    coalesce(1.0 / (rrf_k + ranked.text_rank), 0.0) * full_text_weight
      + coalesce(1.0 / (rrf_k + ranked.meaning_rank), 0.0) * semantic_weight as score
  from private.search_passages(
    query_text, query_embedding, least(match_count, 30) * 2, filter_project_id
  ) as ranked
  join public.file_passages p on p.id = ranked.id
  join public.project_files f on f.id = p.file_id
  order by score desc, p.id
  limit least(match_count, 30)
$function$;

REVOKE ALL ON FUNCTION "private"."search_passages"(text, extensions.vector, integer, uuid, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "private"."search_passages"(text, extensions.vector, integer, uuid, integer) TO "authenticated";
