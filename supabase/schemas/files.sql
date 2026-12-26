-- One row per file, holding its current content. `version` is the project
-- revision at which the file last changed, so a path and version pair always
-- identifies one exact write. Paths use the "C" collation: byte order, which
-- also lets prefix lookups use the unique index.
create table public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  path text collate "C" not null,
  content text not null,
  kind text not null default 'text' check (kind in ('text', 'image')),
  asset_id uuid,
  asset jsonb,
  foreign key (project_id, asset_id) references public.image_assets(project_id, id),
  constraint project_files_asset_payload check ((kind = 'text' and asset_id is null and asset is null) or (kind = 'image' and content = '' and asset_id is not null and asset is not null)),
  version bigint not null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint project_files_project_path_key unique (project_id, path),
  constraint project_files_path_valid check (private.is_valid_path(path)),
  constraint project_files_content_size check (octet_length(content) <= 2097152),
  constraint project_files_version_positive check (version > 0)
);

create index project_files_updated_by_idx on public.project_files (updated_by);

alter table public.project_files enable row level security;

revoke all on table public.project_files from anon, authenticated;
grant select on table public.project_files to authenticated;

create policy "People can read files in their projects"
  on public.project_files
  for select
  to authenticated
  using (project_id in (select private.readable_project_ids()));

-- Every saved version of every file, including deletions, so nothing an agent or
-- a person does to a file is unrecoverable. Rows are only ever inserted, with
-- one exception: while people type in a live note, its newest version takes the
-- newer text and the newer number (save_live_text in live_notes.sql). No client
-- can change or delete a row.
--
-- `origin` says how a version came about: `save`, by the app or an agent;
-- `automatic`, typing in a live note that nobody saved by hand; `restore` and
-- `revert`, which brought back or undid `origin_version`; `review`, an accepted
-- suggestion. For typing, `started_at` is when it began. A version that took
-- newer text had every number from `first_version` to `version`, so an earlier
-- one still finds it (link_version in live_notes.sql).
--
-- `agent_client_id` is the OAuth client (agent) that saved it, taken from the
-- caller's token, and null for a save from the app. As for comments, readers
-- see only the agent's name (list_file_authors), so it is the one column they
-- cannot select.
create table public.file_versions (
  file_id uuid not null,
  version bigint not null,
  project_id uuid not null references public.projects (id) on delete cascade,
  path text collate "C" not null,
  content text,
  kind text not null default 'text' check (kind in ('text', 'image')),
  asset_id uuid,
  asset jsonb,
  foreign key (project_id, asset_id) references public.image_assets(project_id, id),
  constraint file_versions_asset_payload check ((kind = 'text' and asset_id is null and asset is null) or (kind = 'image' and asset_id is not null and asset is not null and (deleted or content = ''))),
  deleted boolean not null default false,
  author_id uuid references auth.users (id) on delete set null,
  mutation_id uuid not null,
  created_at timestamptz not null default now(),
  agent_client_id text,
  origin text not null default 'save',
  origin_version bigint,
  started_at timestamptz,
  first_version bigint,
  primary key (file_id, version),
  constraint file_versions_version_positive check (version > 0),
  constraint file_versions_origin check (
    origin in ('save', 'automatic', 'restore', 'revert', 'review') and (origin in ('restore', 'revert')) = (origin_version is not null)),
  constraint file_versions_stretch check (first_version >= 1 and first_version <= version and started_at <= created_at),
  constraint file_versions_content_matches_deleted check (deleted = (content is null)),
  constraint file_versions_agent_client_id_length check (agent_client_id is null or char_length(agent_client_id) <= 255)
);

create index file_versions_project_id_idx on public.file_versions (project_id);
create index file_versions_author_id_idx on public.file_versions (author_id);
-- The versions agents saved, newest first, for Agent changes (agent_changes.sql).
create index file_versions_agent_changes_idx on public.file_versions (project_id, version desc) where agent_client_id is not null;

alter table public.file_versions enable row level security;

revoke all on table public.file_versions from anon, authenticated;
grant select (file_id, version, project_id, path, content, kind, asset_id, asset, deleted, author_id, mutation_id, created_at,
    origin, origin_version, started_at, first_version)
  on table public.file_versions to authenticated;

create policy "People can read file history in their projects"
  on public.file_versions
  for select
  to authenticated
  using (project_id in (select private.readable_project_ids()));

-- Who else wrote a version, when several people typed in a live note before it
-- was saved (live_notes.sql). `author_id` above is the one who typed last. A
-- version by one person has no rows here.
create table public.file_version_coauthors (
  file_id uuid not null,
  version bigint not null,
  -- Counts from 1, in the order they last typed. A deleted account leaves its place empty.
  place integer not null check (place > 0),
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  primary key (file_id, version, place),
  foreign key (file_id, version) references public.file_versions (file_id, version) on delete cascade
);

create index file_version_coauthors_project_id_idx on public.file_version_coauthors (project_id);
create index file_version_coauthors_user_id_idx on public.file_version_coauthors (user_id);

alter table public.file_version_coauthors enable row level security;

revoke all on table public.file_version_coauthors from anon, authenticated;
grant select on table public.file_version_coauthors to authenticated;

create policy "People can read who wrote file versions in their projects"
  on public.file_version_coauthors
  for select
  to authenticated
  using (project_id in (select private.readable_project_ids()));

-- Folders that exist on their own, such as empty ones. Folders that contain
-- files exist implicitly through the file paths.
create table public.project_folders (
  project_id uuid not null references public.projects (id) on delete cascade,
  path text collate "C" not null,
  created_at timestamptz not null default now(),
  primary key (project_id, path),
  constraint project_folders_path_valid check (private.is_valid_path(path))
);

alter table public.project_folders enable row level security;

revoke all on table public.project_folders from anon, authenticated;
grant select on table public.project_folders to authenticated;

create policy "People can read folders in their projects"
  on public.project_folders
  for select
  to authenticated
  using (project_id in (select private.readable_project_ids()));

-- The result of each successful save, keyed by the client's mutation id, so a
-- retried save returns its original result instead of saving twice.
create table private.save_receipts (
  project_id uuid not null references public.projects (id) on delete cascade,
  mutation_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  payload_hash bytea not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (project_id, mutation_id)
);

create index save_receipts_user_id_idx on private.save_receipts (user_id);

alter table private.save_receipts enable row level security;

revoke all on table private.save_receipts from anon, authenticated;
