-- Hybrid search over the passages of notes, drawings and diagrams: keyword and
-- meaning, fused with Reciprocal Rank Fusion. See "Search" in docs/architecture.md.
--
-- Supabase's guides: Hybrid search
-- (https://supabase.com/docs/guides/ai/hybrid-search) and Automatic embeddings
-- (https://supabase.com/docs/guides/ai/automatic-embeddings).

create extension if not exists vector with schema extensions;
create extension if not exists pgmq;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- A passage of a note, diagram or drawing: one heading section, one block of
-- D2, or the text written in a drawing, short enough for the embedding model (supabase/functions/_shared/passages.ts).
-- The `embed` Edge Function writes a file's passages whole, embeddings
-- included; people only read them.
create table public.file_passages (
  id bigint generated always as identity primary key,
  file_id uuid not null references public.project_files (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  ordinal integer not null,
  -- The headings above the passage, outermost first, joined with " > ".
  headings text not null,
  content text not null,
  -- UTF-16 offsets of the passage in the file's content when it was embedded.
  start_offset integer not null,
  end_offset integer not null,
  fts tsvector generated always as (to_tsvector('english', headings || ' ' || content)) stored,
  -- gte-small: 384 dimensions, normalized, so inner product ranks like cosine.
  -- In half precision, 2 bytes a dimension and not 4: half the size here and in
  -- the index, which keeps its own copy. The results hardly change
  -- (docs/architecture.md, Semantic half).
  embedding extensions.halfvec(384) not null,
  constraint file_passages_file_ordinal_key unique (file_id, ordinal),
  constraint file_passages_span check (start_offset >= 0 and end_offset >= start_offset)
);

create index file_passages_project_id_idx on public.file_passages (project_id);
create index file_passages_fts_idx on public.file_passages using gin (fts);
create index file_passages_embedding_idx on public.file_passages using hnsw (embedding extensions.halfvec_ip_ops);

alter table public.file_passages enable row level security;

revoke all on table public.file_passages from anon, authenticated;
grant select on table public.file_passages to authenticated;

create policy "People can read passages in their projects"
  on public.file_passages
  for select
  to authenticated
  using (project_id in (select private.readable_project_ids()));

-- Embeddings the `embed` function made for a file since its passages were last
-- written, keyed by the SHA-256 (hex) of what the model read. Each is kept as
-- soon as it is made, so a job stopped partway (by the function's CPU limit,
-- say) carries on where it stopped when it comes back. Writing the file's
-- passages clears them. Only the function reads or writes them.
create table private.passage_embeddings (
  file_id uuid not null references public.project_files (id) on delete cascade,
  input_hash text not null,
  embedding extensions.halfvec(384) not null,
  primary key (file_id, input_hash)
);

alter table private.passage_embeddings enable row level security;

revoke all on table private.passage_embeddings from anon, authenticated;

-- Notes, diagrams and drawings whose passages are out of date. A rename can make a file
-- searchable or not, so paths count as well as content. The `embed` function
-- decides what the file needs from its current row.
create function private.queue_file_passages()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.kind = 'text' and private.is_searchable_path(new.path))
    or (tg_op = 'UPDATE' and old.kind = 'text' and private.is_searchable_path(old.path)) then
    perform pgmq.send('file_passages', jsonb_build_object('fileId', new.id));
    -- The first save in a while is sent at once. The timer sends those that
    -- follow together, so someone typing does not cause a request per save.
    if private.start_timer('process-file-passages') then
      begin
        perform private.process_file_passages();
      exception when others then
        -- The save goes on, and the timer tries again.
        raise warning 'Sending saved files to the embed function failed: %', sqlerrm;
      end;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function private.queue_file_passages() from public, anon, authenticated;

create trigger queue_file_passages
  after insert or update of content, path on public.project_files
  for each row
  execute function private.queue_file_passages();

-- Notes (.md, .mdx), D2 diagrams and drawings (.excalidraw, and Obsidian's
-- .excalidraw.md) have passages.
create function private.is_searchable_path(path text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select path ~* '\.(md|mdx|d2|excalidraw)$'
$$;

revoke all on function private.is_searchable_path(text) from public, anon, authenticated;

-- The queue of files whose passages are out of date. pg-delta declares pgmq
-- queues and pg_cron jobs as extension intent, so these calls belong here.
select pgmq.create('file_passages');

-- Sends queued files to the `embed` Edge Function in batches, spread over as
-- many requests as may go at once: a worker makes about three embeddings
-- however many files it is sent. A save after a quiet while runs it, and then
-- pg_cron every 10 seconds while files wait (background_work.sql). A job stays
-- hidden while its batch is processed and comes back if the function fails, so
-- failed jobs retry. Until the project URL and a secret key for the function are
-- in Vault (see docs/architecture.md), jobs wait in the queue.
create function private.process_file_passages(
  batch_size integer default 10,
  max_requests integer default 10,
  timeout_milliseconds integer default 300000
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url');
  secret_key text := (select decrypted_secret from vault.decrypted_secrets where name = 'embed_secret_key');
  waiting pgmq.message_record[];
  latest bigint[];
  batch jsonb;
begin
  if project_url is null or secret_key is null then
    return;
  end if;
  waiting := array(select job from pgmq.read('file_passages', timeout_milliseconds / 1000, max_requests * batch_size) as job);
  -- A job is for the file as it is now. So of several for one file, as someone
  -- typing leaves, the last one is enough.
  latest := array(select max(job.msg_id) from unnest(waiting) as job group by job.message ->> 'fileId');
  perform pgmq.delete('file_passages', job.msg_id) from unnest(waiting) as job where job.msg_id <> all (latest);
  for batch in
    select jsonb_agg(job.message || jsonb_build_object('jobId', job.msg_id))
    from (
      select message, msg_id, ntile(max_requests) over (order by msg_id) as batch_number
      from unnest(waiting)
      where msg_id = any (latest)
    ) as job
    group by job.batch_number
  loop
    perform net.http_post(
      url => project_url || '/functions/v1/embed',
      headers => jsonb_build_object('Content-Type', 'application/json', 'apikey', secret_key),
      body => batch,
      timeout_milliseconds => timeout_milliseconds
    );
  end loop;
end;
$$;

revoke all on function private.process_file_passages(integer, integer, integer) from public, anon, authenticated;

select cron.schedule(
  'process-file-passages',
  '10 seconds',
  $$select private.process_file_passages()$$
);

-- The best passages for a search by words and by meaning, each with its rank in
-- the two lists (null where it is not in one), from the projects the caller can
-- read or from one of them.
--
-- A definer, because Postgres does not use the keyword index under RLS: `@@` is
-- not leakproof, so every search read every passage. It keeps to the caller's
-- projects itself, and hybrid_search reads what it returns under RLS.
--
-- Meaning: up to `compare_up_to` passages are all compared, which is exact. In
-- more than that the vector index finds them. It searches everyone's passages
-- and drops the other projects', so for a few among many it would take longer
-- than comparing them, and could come back short. With hnsw.ef_search at 400 it
-- found 99% of the ten nearest among some 17,000 passages of public
-- documentation, and 95% with the default 40, for a millisecond less.
--
-- Planned anew for each call, because the best plan for an account with two
-- passages is not the one for thousands.
create function private.search_passages(
  query_text text,
  query_embedding extensions.vector(384),
  wanted integer,
  filter_project_id uuid default null,
  compare_up_to integer default 5000
)
returns table (id bigint, text_rank bigint, meaning_rank bigint)
language plpgsql
stable
security definer
rows 60
set search_path = ''
set plan_cache_mode = 'force_custom_plan'
set hnsw.iterative_scan = 'relaxed_order'
set hnsw.ef_search = 400
as $$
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
$$;

revoke all on function private.search_passages(text, extensions.vector, integer, uuid, integer) from public, anon;
grant execute on function private.search_passages(text, extensions.vector, integer, uuid, integer) to authenticated;

-- Supabase's documented hybrid search over passages, returning up to 30. It
-- runs as the caller, so RLS keeps results to projects they can read, whatever
-- private.search_passages returns. With filter_project_id, both halves search
-- that one project before they are limited, so its matches are not crowded out
-- by the caller's other projects. Each call counts against the caller's
-- searches a minute (limits.sql), which is why the function is volatile.
create function public.hybrid_search(
  query_text text,
  query_embedding extensions.vector(384),
  match_count integer,
  full_text_weight double precision default 1,
  semantic_weight double precision default 1,
  rrf_k integer default 50,
  filter_project_id uuid default null
)
returns table (
  passage_id bigint,
  project_id uuid,
  file_id uuid,
  path text,
  headings text,
  content text,
  start_offset integer,
  end_offset integer,
  score double precision
)
language sql
security invoker
set search_path = ''
as $$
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
$$;

revoke all on function public.hybrid_search(text, extensions.vector, integer, double precision, double precision, integer, uuid) from public, anon;
grant execute on function public.hybrid_search(text, extensions.vector, integer, double precision, double precision, integer, uuid) to authenticated;
