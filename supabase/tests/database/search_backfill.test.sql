-- Files already present before indexing had no insert or rename to queue them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(3);

insert into auth.users (id, email) values ('11111111-1111-4111-8111-111111111111', 'reader@example.com');
insert into public.projects (id, owner_id, title)
values ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Search');

alter table public.project_files disable trigger queue_file_passages;
insert into public.project_files (project_id, path, version, content)
select 'aaaaaaaa-0000-4000-8000-000000000001', path, 1, body from (values
  ('bom.md', U&'\FEFF# Budget\000A#\000ABody'), ('claimed.md', '# Last heading'),
  ('old.MD', 'older text'), ('old.mdx', 'more'), ('flow.d2', 'a -> b'),
  ('outline.md', E'# First\nBody\n## Second'), ('pending.md', 'already waiting'),
  ('table.csv', 'a,b'), ('sketch.excalidraw.md', '{}'), ('layout.excalidraw', '{}')
) files(path, body);
alter table public.project_files enable trigger queue_file_passages;

-- One file has a passage for its body but none for its last title.
insert into public.file_passages(file_id, project_id, ordinal, headings, content, start_offset, end_offset, embedding)
select id, project_id, 0, 'First', 'Body', 8, 12, array_fill(0::real, array[384])::extensions.vector
from public.project_files where path in ('outline.md', 'bom.md');
select pgmq.send('file_passages', jsonb_build_object('fileId', id))
from public.project_files where path in ('pending.md', 'claimed.md');
update pgmq.q_file_passages set read_ct = 1, vt = now() + interval '5 minutes'
where message ->> 'fileId' = (select id::text from public.project_files where path = 'claimed.md');

create temporary view jobs as
select f.path, q.read_ct, q.vt from pgmq.q_file_passages q join public.project_files f on q.message ->> 'fileId' = f.id::text
where f.project_id = 'aaaaaaaa-0000-4000-8000-000000000001';
select unnest(statements) from supabase_migrations.schema_migrations where version = '20261230154200' \gexec
select bag_eq('select path from jobs', array['old.MD','old.mdx','flow.d2','outline.md','pending.md','bom.md','claimed.md','claimed.md'],
  'Untouched files and existing outlines get a job, without repeating pending jobs or drawings');
select unnest(statements) from supabase_migrations.schema_migrations where version = '20261230154200' \gexec
select is((select count(*) from jobs), 8::bigint, 'Rerunning while jobs wait adds nothing');
select is((select count(*) from jobs where path = 'claimed.md' and read_ct = 0 and vt >= now() + interval '5 minutes'),
  1::bigint, 'An older worker finishing after the migration leaves one fresh job after its timeout');
select * from finish();
rollback;
