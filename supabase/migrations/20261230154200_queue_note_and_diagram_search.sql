-- Data only. Before the search trigger, a saved file got no job until
-- someone changed it. Existing notes can also have headings without body
-- text missing from their passages. The worker reuses unchanged embeddings.
-- A job already claimed by the previous worker can still write the old
-- result. Leave a fresh job after the five-minute worker timeout.
select pgmq.send('file_passages', jsonb_build_object('fileId', f.id), 300)
from public.project_files f
where f.kind = 'text'
  and f.path ~* '\.(mdx?|d2)$'
  and f.path !~* '\.excalidraw\.md$'
  and not exists (
    select 1 from pgmq.q_file_passages q where q.read_ct = 0 and q.message ->> 'fileId' = f.id::text
  )
  and (
    not exists (select 1 from public.file_passages p where p.file_id = f.id)
    or (f.path ~* '\.mdx?$' and ltrim(f.content, chr(65279)) ~ '(^|[\r\n])[ \t]*(#{1,6}[ \t]|[=-]+[ \t]*([\r\n]|$))')
  );
