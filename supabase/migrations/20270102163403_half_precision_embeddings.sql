SET local check_function_bodies = off;

-- Written by hand: reading a vector loads pgvector in this session, which
-- defines hnsw.iterative_scan and hnsw.ef_search. Until then they are unknown
-- parameters, and only a superuser may set one in a function, which the role
-- running `supabase db push` is not.
SELECT '[0]'::extensions.vector;

DROP INDEX "public"."file_passages_embedding_idx";

ALTER TABLE "private"."passage_embeddings"
  ALTER COLUMN "embedding" DROP DEFAULT;

ALTER TABLE "private"."passage_embeddings"
  ALTER COLUMN "embedding" TYPE extensions.halfvec(384) USING "embedding"::extensions.halfvec(384);

ALTER TABLE "public"."file_passages"
  ALTER COLUMN "embedding" DROP DEFAULT;

ALTER TABLE "public"."file_passages"
  ALTER COLUMN "embedding" TYPE extensions.halfvec(384) USING "embedding"::extensions.halfvec(384);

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
  meaning extensions.halfvec(384) := query_embedding;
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
        select p.id, p.embedding operator(extensions.<#>) meaning as distance
        from public.file_passages p
        where p.project_id = any (project_ids)
        order by p.embedding operator(extensions.<#>) meaning
        limit wanted
      ) as found
      order by found.distance, found.id
    );
  else
    -- Materialized, so that every distance is worked out before they are put in
    -- order, without the index.
    nearest := array(
      with compared as materialized (
        select p.id, p.embedding operator(extensions.<#>) meaning as distance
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

CREATE INDEX file_passages_embedding_idx ON public.file_passages USING hnsw (embedding extensions.halfvec_ip_ops);
