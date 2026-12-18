-- Only the admin API can register validated manifest items or move a file.
-- Both operations lock the parent first. No network/storage work inside the lock.
create or replace function public.register_person_select_upload_batch(
  p_event_id uuid, p_job_id uuid, p_layout text, p_source_name text,
  p_total integer, p_files jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  j public.person_select_upload_jobs%rowtype;
  done text[];
  batch_size integer := jsonb_array_length(p_files);
  ts timestamptz;
begin
  if batch_size < 1 or batch_size > 1000 or batch_size > p_total then
    raise exception 'invalid batch' using errcode = '22023';
  end if;
  if p_job_id is null then
    insert into public.person_select_upload_jobs(event_id,project_title,source_name,layout,total_count,pending_count)
      select id, title, p_source_name, p_layout, p_total, p_total
      from public.person_select_events where id = p_event_id
      returning * into strict j;
  else
    select * into strict j from public.person_select_upload_jobs
      where id = p_job_id and event_id = p_event_id and layout = p_layout and total_count = p_total
      and status in ('queued','uploading','paused') for update;
    if (select count(*) from public.person_select_upload_job_files where job_id = j.id) + batch_size > p_total then
      raise exception 'invalid batch size' using errcode = '22023';
    end if;
  end if;
  ts := greatest(clock_timestamp(), j.updated_at + interval '1 millisecond');
  -- Unregistered files are already in pending_count, so an early worker cannot finish the job.
  with registered as (
    insert into public.person_select_upload_job_files(
      job_id,event_id,relative_path,file_name,file_size,last_modified,idempotency_key,status,image_id,completed_at
    )
    select j.id,p_event_id,f."relativePath",f."fileName",f.size,f."lastModified",f."idempotencyKey",
           case when i.id is null then 'pending' else 'completed' end, i.id,
           case when i.id is not null then ts end
    from jsonb_to_recordset(p_files) as f("relativePath" text,"fileName" text,size bigint,"lastModified" bigint,"idempotencyKey" text)
    left join public.person_select_images i on i.event_id = p_event_id and i.source_rel_path = f."relativePath"
    returning relative_path, image_id
  )
  select coalesce(array_agg(relative_path), array[]::text[]) into done from registered where image_id is not null;
  j.success_count := j.success_count + cardinality(done);
  j.pending_count := j.pending_count - cardinality(done);
  if j.success_count = j.total_count then j.status := 'completed';
  elsif j.pending_count = 0 and j.active_count = 0 and j.failed_count > 0 and j.status <> 'paused' then
    j.status := case when j.success_count > 0 then 'partial_failed' else 'failed' end;
  end if;
  update public.person_select_upload_jobs set
    success_count = j.success_count, pending_count = j.pending_count, status = j.status,
    completed_at = case when j.status in ('completed','failed','partial_failed') then ts end, updated_at = ts
    where id = j.id returning * into j;
  return jsonb_build_object('job', to_jsonb(j), 'completedPaths', done);
end;
$$;

create or replace function public.checkpoint_person_select_upload(
  p_event_id uuid, p_job_id uuid, p_path text, p_status text,
  p_attempts integer, p_error text, p_image_id uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  j public.person_select_upload_jobs%rowtype;
  f public.person_select_upload_job_files%rowtype;
  ts timestamptz;
begin
  select * into strict j from public.person_select_upload_jobs
    where id = p_job_id and event_id = p_event_id for update;
  select * into strict f from public.person_select_upload_job_files
    where job_id = j.id and relative_path = p_path and event_id = p_event_id for update;
  if p_status not in ('failed','completed','uploading') or p_status is null then
    raise exception 'invalid file status' using errcode = '22023';
  end if;
  if j.status = 'canceled' or f.status in ('completed','canceled') or
     (j.status = 'paused' and p_status <> 'completed') or f.status = p_status then
    return jsonb_build_object('job',to_jsonb(j),'fileId',f.id,'fileStatus',f.status);
  end if;
  if p_status = 'completed' and not exists (
    select 1 from public.person_select_images where id = p_image_id and event_id = p_event_id and source_rel_path = p_path
  ) then raise exception 'missing uploaded image' using errcode = '22023'; end if;
  ts := greatest(clock_timestamp(), j.updated_at + interval '1 millisecond');
  update public.person_select_upload_job_files set
    status = p_status, attempts = coalesce(p_attempts, f.attempts), image_id = p_image_id, error = p_error,
    started_at = case when p_status = 'uploading' then ts else f.started_at end,
    completed_at = case when p_status <> 'uploading' then ts end, updated_at = ts
    where id = f.id;
  j.pending_count := j.pending_count - (f.status = 'pending')::int;
  j.active_count := j.active_count + (p_status = 'uploading')::int - (f.status = 'uploading')::int;
  j.failed_count := j.failed_count + (p_status = 'failed')::int - (f.status = 'failed')::int;
  j.success_count := j.success_count + (p_status = 'completed')::int;
  j.status := case
    when j.success_count = j.total_count then 'completed'
    when j.status = 'paused' then 'paused'
    when j.active_count > 0 then 'uploading'
    when j.pending_count > 0 then 'queued'
    when j.success_count > 0 then 'partial_failed' else 'failed' end;
  update public.person_select_upload_jobs set
    status = j.status, active_count = j.active_count, success_count = j.success_count,
    pending_count = j.pending_count, failed_count = j.failed_count, error = p_error,
    started_at = coalesce(j.started_at, ts), updated_at = ts, needs_file_reselection = false,
    completed_at = case when j.status in ('completed','failed','partial_failed') then ts end
    where id = j.id returning * into j;
  return jsonb_build_object('job',to_jsonb(j),'fileId',f.id,'fileStatus',p_status);
end;
$$;

revoke all on function public.register_person_select_upload_batch(uuid,uuid,text,text,integer,jsonb) from public, anon, authenticated;
revoke all on function public.checkpoint_person_select_upload(uuid,uuid,text,text,integer,text,uuid) from public, anon, authenticated;
grant execute on function public.register_person_select_upload_batch(uuid,uuid,text,text,integer,jsonb) to service_role;
grant execute on function public.checkpoint_person_select_upload(uuid,uuid,text,text,integer,text,uuid) to service_role;
