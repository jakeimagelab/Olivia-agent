-- Run against an isolated migrated database. All fixtures are rolled back.
begin;
do $$
declare
  e uuid;
  j uuid;
  img uuid;
  r jsonb;
  batch jsonb;
begin
  insert into public.person_select_events(slug,title,deadline_at)
    values (gen_random_uuid()::text, '업로드 테스트', now()) returning id into e;
  insert into public.person_select_images(event_id,source_rel_path) values (e,'B/001.jpg');
  batch := '[{"relativePath":"A/001.jpg","fileName":"001.jpg","size":100,"lastModified":1,"idempotencyKey":"a"}]';
  r := public.register_person_select_upload_batch(e,null,'project','원본',2,batch);
  j := (r->'job'->>'id')::uuid;
  perform public.checkpoint_person_select_upload(e,j,'A/001.jpg','uploading',1,null,null);
  r := public.checkpoint_person_select_upload(e,j,'A/001.jpg','uploading',1,null,null);
  assert (r->'job'->>'active_count')::int = 1;
  r := public.checkpoint_person_select_upload(e,j,'A/001.jpg','failed',1,'retry',null);
  assert r->'job'->>'status' = 'queued';
  batch := '[{"relativePath":"B/001.jpg","fileName":"001.jpg","size":100,"lastModified":2,"idempotencyKey":"b"}]';
  r := public.register_person_select_upload_batch(e,j,'project','원본',2,batch);
  assert r->'completedPaths' = '["B/001.jpg"]'::jsonb;
  assert r->'job'->>'status' = 'partial_failed';
  r := public.checkpoint_person_select_upload(e,j,'A/001.jpg','uploading',2,null,null);
  assert (r->'job'->>'failed_count')::int = 0;
  insert into public.person_select_images(event_id,source_rel_path) values (e,'A/001.jpg') returning id into img;
  perform public.checkpoint_person_select_upload(e,j,'A/001.jpg','completed',null,null,img);
  r := public.checkpoint_person_select_upload(e,j,'A/001.jpg','completed',null,null,img);
  assert r->'job'->>'status' = 'completed' and (r->'job'->>'success_count')::int = 2;
  assert not has_function_privilege('anon','public.checkpoint_person_select_upload(uuid,uuid,text,text,integer,text,uuid)','EXECUTE');
  assert not has_function_privilege('authenticated','public.register_person_select_upload_batch(uuid,uuid,text,text,integer,jsonb)','EXECUTE');
end;
$$;
rollback;
