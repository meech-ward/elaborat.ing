-- Categories inside categories. Every fixture and mutation rolls back.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

select function_privs_are('public', 'move_project_category', array['uuid', 'uuid'], 'authenticated', array['EXECUTE'], 'Signed-in people can move their categories');
select function_privs_are('public', 'move_project_category', array['uuid', 'uuid'], 'anon', array[]::text[], 'Anonymous users cannot move categories');
select function_privs_are('private', 'project_category_path', array['uuid'], 'authenticated', array[]::text[], 'Clients cannot walk categories by id');
select function_privs_are('private', 'project_category_contents', array['uuid'], 'authenticated', array[]::text[], 'Clients cannot list what is inside any category');
select function_privs_are('private', 'check_project_category_place', array['uuid', 'uuid'], 'authenticated', array[]::text[], 'Clients cannot call the internal place check');
select function_privs_are('private', 'check_project_category_reachable', array['public.project_categories'], 'authenticated', array[]::text[], 'Clients cannot call the internal archive check');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.proname = 'create_project_category'), 2, 'One create function in each schema, so a call without parent_id has one match');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.proname = 'set_project_category_archived'), 2, 'And one archive function, so a call without with_contents has one match');

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'nested-alice@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'nested-bob@example.com'),
  ('33333333-3333-4333-8333-333333333333', 'nested-limits@example.com');
insert into public.projects (id, owner_id, title, revision) values
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Launch', 7);

-- A category id from a short number, and what the signed-in person's list says about it.
create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('caaaaaaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.category(n integer) returns jsonb language sql as $$
  select value from jsonb_array_elements(public.list_project_categories())
  where value ->> 'id' = pg_temp.id(n)::text
$$;
create function pg_temp.make(n integer, name text, inside integer default null) returns jsonb language sql as $$
  select public.create_project_category(pg_temp.id(n), name, pg_temp.id(inside))
$$;
-- The names of the active categories, or of the archived ones.
create function pg_temp.names(archived boolean) returns text language sql as $$
  select coalesce(string_agg(value ->> 'name', ', ' order by value ->> 'name'), '')
  from jsonb_array_elements(public.list_project_categories())
  where (value -> 'archived_at' <> 'null'::jsonb) = archived
$$;

set local role authenticated;
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';

-- Creating. 1 Videos > 2 Shorts > 3 Supabase, and 4 Talks.
select is(public.create_project_category(category_id => pg_temp.id(1), name => 'Videos') -> 'parent_id', 'null'::jsonb, 'A call that names no parent, as older apps and agents make it, creates a top-level category');
select is(pg_temp.make(2, 'Shorts', 1) ->> 'parent_id', pg_temp.id(1)::text, 'A category can be created inside another');
select is(pg_temp.make(3, 'Supabase', 2) ->> 'parent_id', pg_temp.id(2)::text, 'And one inside that');
select is(pg_temp.make(4, 'Talks') -> 'parent_id', 'null'::jsonb, 'A null parent is the top');
select is(pg_temp.make(3, 'Supabase', 4) ->> 'parent_id', pg_temp.id(2)::text, 'Repeating a create never moves the category');
select is(pg_temp.category(1) ->> 'revision', '0', 'Creating inside a category does not change that category');
select throws_ok($$ select pg_temp.make(9, 'Lost', 99) $$, '42501', 'The category to put this in is unavailable.', 'A parent must exist');
select is(pg_temp.category(9), null, 'A refused create leaves nothing behind');

-- Names are unique in one place, not in the account.
select is(pg_temp.make(5, 'Supabase', 4) ->> 'name', 'Supabase', 'The same name can be used in another category');
select is(pg_temp.make(6, 'Videos', 1) ->> 'name', 'Videos', 'A category can share the name of the one it is inside');
select throws_ok($$ select pg_temp.make(9, 'SHORTS', 1) $$, '23505', 'A category with that name already exists. Choose a different name.', 'Two categories in one place cannot share a name, ignoring case');
select throws_ok($$ select pg_temp.make(9, 'talks') $$, '23505', 'A category with that name already exists. Choose a different name.', 'The top level is one place');
select throws_ok($$ select public.rename_project_category(pg_temp.id(6), 'Shorts') $$, '23505', 'A category with that name already exists. Choose a different name.', 'A rename checks the names beside it');
select lives_ok($$ select public.rename_project_category(pg_temp.id(6), 'Talks') $$, 'A rename can use a name from another place');

-- Projects stay where they were put, and the list says only that.
select lives_ok($$ select public.set_project_category_membership(pg_temp.id(3), 'aaaaaaaa-0000-4000-8000-000000000001', true) $$, 'A project goes in a category inside others');
select is(pg_temp.category(3) -> 'project_ids', '["aaaaaaaa-0000-4000-8000-000000000001"]'::jsonb, 'The category lists its project');
select is(pg_temp.category(1) -> 'project_ids', '[]'::jsonb, 'The ones it is inside do not, so an app that sends them back never assigns the project to them');

-- Moving.
select is(public.move_project_category(pg_temp.id(2), pg_temp.id(1)) ->> 'revision', '0', 'Moving a category to where it is changes nothing');
select is(public.move_project_category(pg_temp.id(2), pg_temp.id(4)) ->> 'parent_id', pg_temp.id(4)::text, 'A category moves into another');
select is(pg_temp.category(2) ->> 'revision', '1', 'A move increments its revision');
select is(pg_temp.category(3), pg_temp.category(3) || jsonb_build_object('parent_id', pg_temp.id(2), 'revision', 1, 'project_ids', '["aaaaaaaa-0000-4000-8000-000000000001"]'::jsonb), 'What is inside it follows without changing');
select is(public.move_project_category(pg_temp.id(2), null) -> 'parent_id', 'null'::jsonb, 'A null parent moves it to the top');
select is(public.move_project_category(pg_temp.id(2), pg_temp.id(1)) ->> 'parent_id', pg_temp.id(1)::text, 'And it can go back');
select throws_ok($$ select public.move_project_category(pg_temp.id(1), pg_temp.id(1)) $$, '22023', 'A category cannot go inside itself or a category inside it.', 'A category cannot go inside itself');
select throws_ok($$ select public.move_project_category(pg_temp.id(1), pg_temp.id(3)) $$, '22023', 'A category cannot go inside itself or a category inside it.', 'Nor inside one it holds, however far down');
select throws_ok($$ select public.move_project_category(pg_temp.id(5), pg_temp.id(2)) $$, '23505', 'A category with that name is already there. Rename one of them first.', 'A move checks the names where it goes');
select is(pg_temp.category(5) ->> 'parent_id', pg_temp.id(4)::text, 'A refused move changes nothing');
select throws_ok($$ select public.move_project_category(pg_temp.id(99), null) $$, '42501', 'Category unavailable', 'Only an existing category moves');
select throws_ok($$ select public.move_project_category(pg_temp.id(5), pg_temp.id(99)) $$, '42501', 'The category to put this in is unavailable.', 'And only into an existing one');
select is((select revision from public.projects where id = 'aaaaaaaa-0000-4000-8000-000000000001'), 7::bigint, 'Moving categories leaves the project alone');

-- Five levels. 1 Videos > 2 Shorts > 3 Supabase > 7 Auth > 8 Passkeys.
select is(pg_temp.make(7, 'Auth', 3) ->> 'parent_id', pg_temp.id(3)::text, 'A fourth level');
select is(pg_temp.make(8, 'Passkeys', 7) ->> 'parent_id', pg_temp.id(7)::text, 'Categories go five levels deep');
select throws_ok($$ select pg_temp.make(9, 'Sixth', 8) $$, 'PT429', 'Categories can be at most 5 levels deep. Choose a place closer to the top.', 'And no deeper');
select throws_ok($$ select public.move_project_category(pg_temp.id(1), pg_temp.id(4)) $$, 'PT429', 'Categories can be at most 5 levels deep. Choose a place closer to the top.', 'A move counts what the category holds');
select lives_ok($$ select public.set_project_category_archived(pg_temp.id(8), true) $$, 'The deepest one is archived');
select throws_ok($$ select public.move_project_category(pg_temp.id(1), pg_temp.id(4)) $$, 'PT429', null, 'An archived category inside still counts, so it can be restored');
select throws_ok($$ select public.move_project_category(pg_temp.id(8), pg_temp.id(4)) $$, '55000', 'Category is archived', 'An archived category stays where it is');

-- Archiving takes what is inside along. 8 Passkeys was archived by itself before.
select set_config('test.revision', pg_temp.category(3) ->> 'revision', true);
select ok(public.set_project_category_archived(pg_temp.id(1), true) -> 'archived_at' <> 'null'::jsonb, 'A category with others inside is archived');
select is(pg_temp.names(false), 'Supabase, Talks', 'Everything inside it is archived too, and nothing else');
select is((select count(distinct value ->> 'archived_at')::int from jsonb_array_elements(public.list_project_categories()) where value ->> 'id' in (pg_temp.id(1)::text, pg_temp.id(2)::text, pg_temp.id(3)::text, pg_temp.id(6)::text, pg_temp.id(7)::text)), 1, 'They share one time');
select isnt(pg_temp.category(8) ->> 'archived_at', pg_temp.category(1) ->> 'archived_at', 'The one archived before keeps its own');
select is((pg_temp.category(3) ->> 'revision')::int, current_setting('test.revision')::int + 1, 'Each one counts it as a change');
select is(pg_temp.category(3) -> 'project_ids', '["aaaaaaaa-0000-4000-8000-000000000001"]'::jsonb, 'Archiving keeps the projects assigned');
select lives_ok($$ select public.set_project_category_archived(pg_temp.id(1), true) $$, 'Archiving again is a no-op');
select is(pg_temp.category(1) ->> 'revision', '1', 'And changes nothing');
select throws_ok($$ select pg_temp.make(9, 'Late', 2) $$, '55000', 'The category to put this in is archived. Restore it first.', 'Nothing is created inside an archived category');
select throws_ok($$ select public.move_project_category(pg_temp.id(4), pg_temp.id(2)) $$, '55000', 'The category to put this in is archived. Restore it first.', 'Nothing moves inside one');
select throws_ok($$ select public.set_project_category_archived(pg_temp.id(3), false) $$, '55000', 'This category is inside Videos, which is archived. Restore that category first.', 'One inside an archived category waits for the outermost');
select throws_ok($$ select public.rename_project_category(pg_temp.id(3), 'Database') $$, '55000', 'This category is inside Videos, which is archived. Restore that category first.', 'Nor can it be renamed, so its name is still free when it comes back');
select throws_ok($$ select public.set_project_categories('aaaaaaaa-0000-4000-8000-000000000001', array[pg_temp.id(4), pg_temp.id(3)]) $$, '42501', 'Category unavailable', 'An app that still shows it as active cannot assign to it');
select lives_ok($$ select public.set_project_categories('aaaaaaaa-0000-4000-8000-000000000001', array[pg_temp.id(4)]) $$, 'Assigning elsewhere meanwhile');
select ok(pg_temp.category(3) -> 'project_ids' ? 'aaaaaaaa-0000-4000-8000-000000000001', 'Keeps the archived assignment');

-- Restoring brings back the same ones.
select is(pg_temp.make(9, 'videos') ->> 'name', 'videos', 'An archived name can be reused');
select throws_ok($$ select public.set_project_category_archived(pg_temp.id(1), false, true) $$, '23505', 'A category with that name already exists. Rename this category before restoring it.', 'Then restoring says so');
select is(pg_temp.names(true), 'Auth, Passkeys, Shorts, Supabase, Talks, Videos', 'And restores none of them');
select lives_ok($$ select public.rename_project_category(pg_temp.id(1), 'Old videos') $$, 'The outermost archived category can be renamed');
select is(public.set_project_category_archived(pg_temp.id(1), false, true) -> 'archived_at', 'null'::jsonb, 'And restored');
select is(pg_temp.names(true), 'Passkeys', 'Everything archived with it is back, and the one archived before is not');
select is(pg_temp.category(3) ->> 'parent_id', pg_temp.id(2)::text, 'Each one where it was');
select ok(pg_temp.category(3) -> 'project_ids' ? 'aaaaaaaa-0000-4000-8000-000000000001', 'With its projects');
select is(public.set_project_category_archived(pg_temp.id(8), false) -> 'archived_at', 'null'::jsonb, 'The other one can now be restored by itself');

-- An app from before nesting names one category and hears only about that one.
select lives_ok($$ select public.set_project_category_archived(pg_temp.id(1), true) $$, 'The group is archived again');
select is(public.set_project_category_archived(pg_temp.id(1), false) -> 'archived_at', 'null'::jsonb, 'An older app restores the outermost');
select is(pg_temp.names(true), 'Auth, Passkeys, Shorts, Supabase, Talks', 'And nothing that it would not show as restored');
select lives_ok($$ select public.set_project_categories('aaaaaaaa-0000-4000-8000-000000000001', array[pg_temp.id(1)]) $$, 'So the choices it then saves for a project');
select ok(pg_temp.category(3) -> 'project_ids' ? 'aaaaaaaa-0000-4000-8000-000000000001', 'Keep the project in the ones still archived');
select is(public.set_project_category_archived(pg_temp.id(2), false, true) -> 'archived_at', 'null'::jsonb, 'The next one in can then be restored with what it holds');
select is(pg_temp.names(true), 'Talks', 'Which leaves the one beside it');
select is(public.set_project_category_archived(pg_temp.id(6), false, true) -> 'archived_at', 'null'::jsonb, 'To be restored by itself');
select is(pg_temp.names(true), '', 'And then nothing is archived');

-- Connected agents organize the same way, and cannot delete.
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","client_id":"44444444-4444-4444-8444-444444444444"}';
select lives_ok($$ select public.move_project_category(pg_temp.id(5), null) $$, 'Connected agents can move their user categories');
select throws_ok($$ delete from public.project_categories where id = pg_temp.id(5) $$, '42501', null, 'And cannot delete them');
select throws_ok($$ update public.project_categories set parent_id = null where id = pg_temp.id(3) $$, '42501', null, 'Nor write the table directly');

-- Bob sees none of it and cannot use it.
set local request.jwt.claims to '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is(public.list_project_categories(), '[]'::jsonb, 'Another account lists none of them');
select is((select count(*)::int from public.project_categories where parent_id is not null), 0, 'Nor reads their places from the table');
select is(public.create_project_category('cbbbbbbb-0000-4000-8000-000000000001', 'Mine') ->> 'name', 'Mine', 'Bob has a category');
select throws_ok($$ select public.create_project_category('cbbbbbbb-0000-4000-8000-000000000002', 'Inside', pg_temp.id(1)) $$, '42501', 'The category to put this in is unavailable.', 'He cannot create inside another person category');
select throws_ok($$ select public.move_project_category('cbbbbbbb-0000-4000-8000-000000000001', pg_temp.id(1)) $$, '42501', 'The category to put this in is unavailable.', 'Nor move his there');
select throws_ok($$ select public.move_project_category(pg_temp.id(2), 'cbbbbbbb-0000-4000-8000-000000000001') $$, '42501', 'Category unavailable', 'Nor take one');

-- The table itself holds the rules a function could get wrong.
reset role;
select throws_ok($$ update public.project_categories set parent_id = pg_temp.id(1) where id = 'cbbbbbbb-0000-4000-8000-000000000001' $$, '23503', null, 'A category is only ever inside one of the same person');
select throws_ok($$ update public.project_categories set parent_id = id where id = pg_temp.id(1) $$, '23514', null, 'And never inside itself');

-- A restore that would pass the active limit brings back nothing.
insert into public.project_categories (id, owner_id, name) values ('cccccccc-0000-4000-8000-000000000001', '33333333-3333-4333-8333-333333333333', 'Group');
insert into public.project_categories (id, owner_id, parent_id, name)
select ('cccccccc-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '33333333-3333-4333-8333-333333333333', 'cccccccc-0000-4000-8000-000000000001', 'Inside ' || i from generate_series(2, 3) as s(i);
set local role authenticated;
set local request.jwt.claims to '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select lives_ok($$ select public.set_project_category_archived('cccccccc-0000-4000-8000-000000000001', true) $$, 'Three are archived together');
reset role;
insert into public.project_categories (id, owner_id, name)
select ('cccccccc-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '33333333-3333-4333-8333-333333333333', 'Category ' || i from generate_series(10, 135) as s(i);
set local role authenticated;
set local request.jwt.claims to '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select throws_ok($$ select public.set_project_category_archived('cccccccc-0000-4000-8000-000000000001', false, true) $$, 'PT429', 'You have reached the limit of 128 active categories. Archive one to make room.', 'With 126 active, three do not fit');
select is((select count(*)::int from jsonb_array_elements(public.list_project_categories()) where value -> 'archived_at' <> 'null'::jsonb), 3, 'And all three stay archived');

-- Deleting an account removes its categories in one go, whatever is inside what.
reset role;
select lives_ok($$ delete from auth.users where id = '33333333-3333-4333-8333-333333333333' $$, 'An account with categories inside others can be deleted');
select is((select count(*)::int from public.project_categories where owner_id = '33333333-3333-4333-8333-333333333333'), 0, 'And leaves none behind');

select * from finish();
rollback;
