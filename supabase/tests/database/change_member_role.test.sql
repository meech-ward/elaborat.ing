begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

select function_privs_are('public', 'change_member_role', array['uuid','uuid','text','timestamp with time zone','text'], 'anon', array[]::text[], 'Anonymous callers cannot change roles');
select function_privs_are('private', 'change_member_role', array['uuid','uuid','text','timestamp with time zone','text'], 'anon', array[]::text[], 'Nor can they call the definer');

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'owner@example.com'),
  ('22222222-2222-4222-8222-222222222222', 'member@example.com');
set local role authenticated;
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
select public.create_project('aaaaaaaa-0000-4000-8000-000000000001', 'Notes');
select public.share_project('aaaaaaaa-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'viewer');

-- The owner read Viewer at the invitation time returned by list_members.
create temporary table observed as
select (public.list_members('aaaaaaaa-0000-4000-8000-000000000001')->1->>'invited_at')::timestamptz as stamp;
create function pg_temp.change_role(previous text, next_role text)
returns jsonb language sql as $$
  select public.change_member_role('aaaaaaaa-0000-4000-8000-000000000001',
    '22222222-2222-4222-8222-222222222222', previous, stamp, next_role) from observed
$$;

select lives_ok($$ select pg_temp.change_role('viewer', 'commenter') $$, 'An intentional pending change is allowed');
select is((select accepted_at from public.project_members), null::timestamptz, 'An invitation stays pending');
select throws_ok($$ select pg_temp.change_role('viewer', 'editor') $$, 'PT409', null, 'A competing role change stands');
select is((select role from public.project_members), 'commenter', 'No overwrite');
select throws_ok($$ select pg_temp.change_role('commenter', null) $$, '22023', null, 'A change cannot remove someone');

set local request.jwt.claims to '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
select public.accept_invitation('aaaaaaaa-0000-4000-8000-000000000001');
select throws_ok($$ select pg_temp.change_role('commenter', 'editor') $$, '42501', null, 'Only the owner can change roles');
set local request.jwt.claims to '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
select lives_ok($$ select pg_temp.change_role('commenter', 'viewer') $$, 'The owner can change an accepted member');
select ok((select accepted_at is not null from public.project_members), 'Access stays accepted');

select public.share_project('aaaaaaaa-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', null);
select throws_ok($$ select pg_temp.change_role('viewer', 'editor') $$, 'PT409', null, 'Removal wins after the original read');
select is((select count(*) from public.project_members), 0::bigint, 'No member or invitation was recreated');
-- Use a different time for a replacement membership in this single transaction.
select public.share_project('aaaaaaaa-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'viewer');
update observed set stamp = stamp - interval '1 minute';
select throws_ok($$ select pg_temp.change_role('viewer', 'editor') $$, 'PT409', null, 'A fresh invitation at the same role needs a fresh confirmation');
select * from finish();
rollback;
