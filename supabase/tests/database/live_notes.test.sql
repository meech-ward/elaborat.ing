begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create function pg_temp.person(who text) returns uuid language sql immutable as $$
  select (case who when 'owner' then '71000000-0000-4000-8000-000000000001'
    when 'editor' then '71000000-0000-4000-8000-000000000002'
    when 'viewer' then '71000000-0000-4000-8000-000000000003'
    when 'invited' then '71000000-0000-4000-8000-000000000004'
    else '71000000-0000-4000-8000-000000000005' end)::uuid
$$;
create function pg_temp.act(who text) returns void language sql as $$
  select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.person(who),'role','authenticated')::text,true)
$$;
create function pg_temp.project() returns uuid language sql immutable as $$ select '72000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.session() returns uuid language sql immutable as $$ select '73000000-0000-4000-8000-000000000001'::uuid $$;
create function pg_temp.file_id() returns uuid language sql security definer as $$ select id from public.project_files where project_id=pg_temp.project() and path='note.md' $$;

select table_privs_are('private','live_notes','authenticated',array[]::text[],'Clients cannot write or read binary room rows directly');
select table_privs_are('private','live_note_updates','authenticated',array[]::text[],'Clients cannot forge update receipts');
select function_privs_are('public','start_live_note',array['uuid','uuid','uuid','uuid','bigint','text'],'authenticated',array[]::text[],'Only the validator service can initialize shared state');
select function_privs_are('public','append_live_note',array['uuid','uuid','uuid','uuid','boolean','bigint','uuid','text','text','text','text'],'authenticated',array[]::text[],'Clients cannot append unvalidated binary updates');
select function_privs_are('public','prepare_live_note_checkpoint',array['uuid','uuid','uuid','uuid','bigint','text'],'authenticated',array[]::text[],'Clients cannot forge prepared checkpoint source');
select function_privs_are('public','read_live_note',array['uuid','uuid','bigint'],'anon',array[]::text[],'Anonymous readers cannot see shared drafts');

insert into auth.users(id,email) select pg_temp.person(who),who||'@live.example.test' from unnest(array['owner','editor','viewer','invited','other']) who;
insert into public.projects(id,owner_id,title) values(pg_temp.project(),pg_temp.person('owner'),'Live tests');
insert into public.project_members(project_id,user_id,role,accepted_at) values
 (pg_temp.project(),pg_temp.person('editor'),'editor',now()),
 (pg_temp.project(),pg_temp.person('viewer'),'viewer',now()),
 (pg_temp.project(),pg_temp.person('invited'),'editor',null);
set local role authenticated;
select pg_temp.act('owner');
select public.save_files(pg_temp.project(),gen_random_uuid(),'[{"op":"put","path":"note.md","content":"Original"}]');
select is(public.read_live_note(pg_temp.project(),pg_temp.file_id()),null::jsonb,'Existing notes have no live room');
set local role service_role;
select is(public.start_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.person('owner'),pg_temp.session(),1,'AA=='),true,'The validator can initialize an exact saved version');
select is(public.start_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.person('editor'),gen_random_uuid(),1,'AA=='),false,'Concurrent room creation reuses the first room');
select throws_ok($$select public.start_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.person('viewer'),gen_random_uuid(),1,'AA==')$$,'42501',null,'Service writes recheck the actual user role');
select throws_ok($$select public.start_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.person('invited'),gen_random_uuid(),1,'AA==')$$,'42501',null,'An unaccepted invitation cannot start a room');
select is(public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),false,0,
 '74000000-0000-4000-8000-000000000001',repeat('a',64),'AQ==','Typing')->>'sequence','1','A validated update advances the room sequence');
select is(public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('editor'),false,0,
 '74000000-0000-4000-8000-000000000002',repeat('b',64),'Ag==','Typing')->>'status','retry','A concurrent validator must reread before appending');
select is(public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),false,0,
 '74000000-0000-4000-8000-000000000001',repeat('a',64),'AQ==','Typing')->>'sequence','1','A lost acknowledgement replays its original sequence');
select throws_ok($$select public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),false,1,
 '74000000-0000-4000-8000-000000000001',repeat('b',64),'Ag==','Typing')$$,'22023',null,'Mutation reuse cannot change the request');
select is(public.prepare_live_note_checkpoint(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),0,'Wrong'),false,'A stale validation cannot prepare a checkpoint');
select is(public.prepare_live_note_checkpoint(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),1,'Updated'),true,'The service prepares current source');
set local role authenticated;
select pg_temp.act('owner');
select is(public.read_live_note(pg_temp.project(),pg_temp.file_id())->>'sequence','1','Authorized reads include the durable head');
select is((select count(*)::int from public.file_versions where file_id=pg_temp.file_id()),1,'Live updates create no file history versions');
select throws_ok($$select public.save_files(pg_temp.project(),gen_random_uuid(),'[{"op":"put","path":"note.md","content":"Overwrite","base_version":1}]')$$,'55000',null,'An older writer cannot replace an active shared note');
select is(public.checkpoint_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),0)->>'status','retry','Stale checkpoint sequence is refused');
select is(public.checkpoint_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),1)->>'version','2','Checkpoint uses the normal saved history');
select is((select content from public.project_files where id=pg_temp.file_id()),'Updated','Checkpoint saves validated source');
select is(public.checkpoint_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),1)->>'version','2','An identical checkpoint creates no duplicate version');
select is((select count(*)::int from public.file_versions where file_id=pg_temp.file_id()),2,'Only one checkpoint version was added');
select pg_temp.act('viewer');
select is(public.read_live_note(pg_temp.project(),pg_temp.file_id())->>'sequence','1','Accepted readers can see the live draft');
select set_config('realtime.topic','live:'||pg_temp.file_id()::text,true);
select is((select count(*)::int from realtime.messages where topic='live:'||pg_temp.file_id()::text),2,'Accepted readers receive start and update signals');
select throws_ok($$insert into realtime.messages(topic,extension,event,payload,private) values('live:'||pg_temp.file_id()::text,'broadcast','changed','{}',true)$$,'42501',null,'A reader cannot forge live broadcasts');
select throws_ok($$select public.checkpoint_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),1)$$,'42501',null,'A viewer cannot checkpoint or close a note');
select pg_temp.act('other');
select is((select count(*)::int from realtime.messages where topic='live:'||pg_temp.file_id()::text),0,'Another account cannot receive live signals');
select throws_ok($$select public.read_live_note(pg_temp.project(),'75000000-0000-4000-8000-000000000001')$$,'42501',null,'Another account cannot read a room by guessed IDs');
select pg_temp.act('invited');
select is((select count(*)::int from realtime.messages where topic='live:'||pg_temp.file_id()::text),0,'Pending invitations cannot receive live signals');
select throws_ok($$select public.read_live_note(pg_temp.project(),'75000000-0000-4000-8000-000000000001')$$,'42501',null,'Pending invitations grant no shared draft access');
reset role;
update public.project_members set accepted_at=null where project_id=pg_temp.project() and user_id=pg_temp.person('editor');
set local role service_role;
select throws_ok($$select public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('editor'),true,1,
 '74000000-0000-4000-8000-000000000003',repeat('c',64),'Aw==','Agent edit')$$,'42501',null,'Revoked members cannot append through the service');
select is(public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),true,1,
 '74000000-0000-4000-8000-000000000003',repeat('c',64),'Aw==','Agent edit','BA==')->>'sequence','2','Compaction accepts the next durable operation');
select is(public.prepare_live_note_checkpoint(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),2,'Final'),true,'The final source is prepared');
set local role authenticated;
select pg_temp.act('owner');
select is(public.read_live_note(pg_temp.project(),pg_temp.file_id(),0)->>'snapshot','BA==','A lagging client gets the compacted snapshot');
select is(public.read_live_note_receipt(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),'74000000-0000-4000-8000-000000000001',repeat('a',64))->>'sequence','1','Compaction retains idempotency receipts');
select is(public.checkpoint_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),2,true)->>'active','false','Finishing checkpoints before closing the room');
select lives_ok($$select public.save_files(pg_temp.project(),gen_random_uuid(),'[{"op":"put","path":"note.md","content":"After live","base_version":3}]')$$,'Ordinary editing resumes after a room is closed');
set local role service_role;
select throws_ok($$select public.append_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.session(),pg_temp.person('owner'),false,2,
 '74000000-0000-4000-8000-000000000004',repeat('d',64),'BA==','Offline edit')$$,'55000',null,'A closed room refuses stale offline writers');
reset role;
update public.projects set archived_at=now() where id=pg_temp.project();
set local role service_role;
select throws_ok($$select public.start_live_note(pg_temp.project(),pg_temp.file_id(),pg_temp.person('owner'),gen_random_uuid(),4,'AA==')$$,'55000',null,'Archived projects cannot open a live room');
reset role;
select * from finish();
rollback;
