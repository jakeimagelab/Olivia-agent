alter table public.conti_scenes
  add column if not exists last_edited_by text check (last_edited_by in ('jake', 'hospital')),
  add column if not exists last_edited_at timestamptz,
  add column if not exists delete_requested boolean not null default false,
  add column if not exists fixed_time_text text,
  add column if not exists internal_note text;

-- The previous note was only used inside Olivia. Move it before exposing the new
-- shooting-order note, so an existing hospital link cannot receive private text.
update public.conti_scenes
set internal_note = note, note = ''
where nullif(note, '') is not null
  and internal_note is null
  and field_sources ->> 'note' is distinct from 'excel'
  and field_sources ->> 'note' is distinct from 'hospital';

alter table public.conti_scenes drop constraint if exists conti_scenes_media_check;
alter table public.conti_scenes add constraint conti_scenes_media_check
  check (media in ('photo', 'video', 'photo_video', 'none'));

-- Keep the history of a scene even if an administrator later removes that scene.
create table public.conti_scene_edits (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.conti_runs(id) on delete cascade,
  scene_id uuid not null,
  field text not null,
  before jsonb,
  after jsonb,
  editor text not null check (editor in ('jake', 'hospital')),
  created_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz
);

create index conti_scene_edits_history_idx on public.conti_scene_edits (scene_id, created_at desc);
create index conti_scene_edits_hospital_pending_idx on public.conti_scene_edits (run_id, scene_id)
  where editor = 'hospital' and reviewed_at is null;

alter table public.conti_scene_edits enable row level security;
revoke all on table public.conti_scene_edits from public, anon, authenticated;
grant select, insert, update, delete on table public.conti_scene_edits to service_role;
create policy "service role manages conti scene edits" on public.conti_scene_edits
  for all to service_role using (true) with check (true);

create function public.record_conti_scene_edits()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  actor text := case when current_setting('olivia.conti_editor', true) = 'hospital' then 'hospital' else 'jake' end;
  previous_values jsonb;
  next_values jsonb;
  field_name text;
  changed boolean := false;
begin
  if tg_op = 'INSERT' then
    if actor = 'hospital' then
      new.updated_at := clock_timestamp();
      new.last_edited_by := actor;
      new.last_edited_at := new.updated_at;
      insert into public.conti_scene_edits (run_id, scene_id, field, after, editor, created_at)
      values (new.run_id, new.id, 'created', to_jsonb(new.name), actor, new.updated_at);
      insert into public.conti_scene_edits (run_id, scene_id, field, after, editor, created_at)
        select new.run_id, new.id, key, to_jsonb(new) -> key, actor, new.updated_at
        from jsonb_object_keys(new.field_sources - 'scene_code') as key
        where to_jsonb(new) -> key not in ('null'::jsonb, '""'::jsonb);
    end if;
    return new;
  end if;

  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  if new.minutes is distinct from old.minutes then
    new.field_sources := new.field_sources - 'minutes_with';
  end if;
  previous_values := to_jsonb(old);
  next_values := to_jsonb(new);
  foreach field_name in array array[
    'name', 'minutes', 'fixed_time_text', 'description', 'space_text', 'people_text',
    'patient_role_text', 'preparation_text', 'note', 'delete_requested', 'sort',
    'keyword', 'group_id', 'media', 'shot_type', 'completed', 'internal_note', 'procedures'
  ] loop
    if field_name = 'sort' and current_setting('olivia.conti_reorder', true) = 'on' then
      continue;
    end if;
    if previous_values -> field_name is distinct from next_values -> field_name then
      insert into public.conti_scene_edits (run_id, scene_id, field, before, after, editor, created_at)
      values (new.run_id, new.id, field_name, previous_values -> field_name, next_values -> field_name, actor, new.updated_at);
      changed := true;
    end if;
  end loop;
  if changed then
    new.last_edited_by := actor;
    new.last_edited_at := new.updated_at;
  end if;
  return new;
end;
$$;

revoke execute on function public.record_conti_scene_edits() from public, anon, authenticated;
drop trigger if exists conti_scenes_updated_at on public.conti_scenes;
create trigger conti_scenes_record_edits before insert or update on public.conti_scenes
  for each row execute function public.record_conti_scene_edits();

-- Each batch locks and version-checks all its rows before writing any of them.
-- For a reorder, the temporary sort values and the final order share one transaction.
create function public.apply_conti_scene_changes(
  target_run uuid,
  share_id uuid default null,
  changes jsonb default '[]'::jsonb,
  new_scene jsonb default null,
  scene_order jsonb default null
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  actor text := case when share_id is null then 'jake' else 'hospital' end;
  previous_actor text := current_setting('olivia.conti_editor', true);
  scene public.conti_scenes%rowtype;
  entry record;
  fields jsonb;
  touched uuid[] := array[]::uuid[];
  new_sort int;
  new_code text;
  prior_order jsonb;
  temporary_base int;
  saved_at timestamptz;
  saved_scenes jsonb;
  conflict_message constant text := '상대방이 먼저 고쳤습니다. 새로고침 후 다시 저장';
begin
  perform 1 from public.conti_runs where id = target_run for update;
  if not found then
    raise sqlstate 'PT404' using message = '콘티를 찾지 못했습니다.';
  end if;

  if share_id is not null then
    perform 1 from public.conti_run_shares
      where id = share_id and run_id = target_run
        and audience = 'hospital' and can_edit and revoked_at is null
      for share;
    if not found then
      raise sqlstate 'PT403' using message = '이 링크에는 작성 권한이 없습니다.';
    end if;
  end if;
  perform set_config('olivia.conti_editor', actor, true);

  if scene_order is not null then
    -- A move must include the current list and versions, including its untouched rows.
    select coalesce(jsonb_object_agg(s.id, to_jsonb(s)), '{}'::jsonb),
      coalesce(max(s.sort), -1) + 1
      into prior_order, temporary_base
      from (
        select id, sort, updated_at from public.conti_scenes
        where run_id = target_run order by id for update
      ) s;
    if (select count(*) from jsonb_object_keys(prior_order)) <> jsonb_array_length(scene_order)
       or (select count(distinct value ->> 'id') from jsonb_array_elements(scene_order)) <> jsonb_array_length(scene_order)
       or exists (
        select 1 from jsonb_array_elements(scene_order) as requested
        where (prior_order -> (requested ->> 'id') ->> 'updated_at')::timestamptz
          is distinct from (requested ->> 'baseUpdatedAt')::timestamptz
       ) then
      raise sqlstate 'PT409' using message = conflict_message;
    end if;
    temporary_base := greatest(temporary_base, jsonb_array_length(scene_order));
    perform set_config('olivia.conti_reorder', 'on', true);

    with positions as (
      select (value ->> 'id')::uuid as id, (ordinality - 1)::int as position
      from jsonb_array_elements(scene_order) with ordinality
    )
    update public.conti_scenes as s
      set sort = temporary_base + positions.position
      from positions where s.id = positions.id and s.run_id = target_run and s.sort <> positions.position;

    with positions as (
      select (value ->> 'id')::uuid as id, (ordinality - 1)::int as position
      from jsonb_array_elements(scene_order) with ordinality
    ), changed as (
      update public.conti_scenes as s
        set sort = positions.position, last_edited_by = actor, last_edited_at = clock_timestamp()
        from positions where s.id = positions.id and s.run_id = target_run and s.sort <> positions.position
        returning s.id, s.sort, s.updated_at
    )
    insert into public.conti_scene_edits (run_id, scene_id, field, before, after, editor, created_at)
      select target_run, id, 'sort', prior_order -> id::text -> 'sort', to_jsonb(sort), actor, updated_at
      from changed;

    perform set_config('olivia.conti_reorder', 'off', true);
    touched := array(select (value ->> 'id')::uuid from jsonb_array_elements(scene_order));
  end if;

  for entry in
    select value as patch, (value ->> 'id')::uuid as id
      from jsonb_array_elements(changes) order by (value ->> 'id')::uuid
  loop
    select * into scene from public.conti_scenes where id = entry.id and run_id = target_run for update;
    if not found then
      raise sqlstate 'PT404' using message = '장면을 찾을 수 없습니다.';
    end if;
    if scene.updated_at is distinct from (entry.patch ->> 'baseUpdatedAt')::timestamptz then
      raise sqlstate 'PT409' using message = conflict_message;
    end if;
    fields := entry.patch -> 'fields';
    if (select bool_or(to_jsonb(scene) -> key is distinct from value) from jsonb_each(fields)) then
      update public.conti_scenes set
        name = case when fields ? 'name' then fields ->> 'name' else scene.name end,
        minutes = case when fields ? 'minutes' then (fields ->> 'minutes')::int else scene.minutes end,
        fixed_time_text = case when fields ? 'fixed_time_text' then fields ->> 'fixed_time_text' else scene.fixed_time_text end,
        description = case when fields ? 'description' then fields ->> 'description' else scene.description end,
        space_text = case when fields ? 'space_text' then fields ->> 'space_text' else scene.space_text end,
        people_text = case when fields ? 'people_text' then fields ->> 'people_text' else scene.people_text end,
        patient_role_text = case when fields ? 'patient_role_text' then fields ->> 'patient_role_text' else scene.patient_role_text end,
        preparation_text = case when fields ? 'preparation_text' then fields ->> 'preparation_text' else scene.preparation_text end,
        note = case when fields ? 'note' then fields ->> 'note' else scene.note end,
        delete_requested = case when fields ? 'delete_requested' then (fields ->> 'delete_requested')::boolean else scene.delete_requested end,
        field_sources = scene.field_sources || coalesce((
          select jsonb_object_agg(key, actor) from jsonb_each(fields)
          where key <> 'delete_requested' and to_jsonb(scene) -> key is distinct from value
        ), '{}'::jsonb)
      where id = scene.id and run_id = target_run;
    end if;
    touched := array_append(touched, scene.id);
  end loop;

  if new_scene is not null then
    select coalesce(max(sort), -1) + 1 into new_sort from public.conti_scenes where run_id = target_run;
    temporary_base := new_sort + 1;
    new_code := 'S' || temporary_base::text;
    while exists (select 1 from public.conti_scenes where run_id = target_run and scene_code = new_code) loop
      temporary_base := temporary_base + 1;
      new_code := 'S' || temporary_base::text;
    end loop;
    insert into public.conti_scenes
      (run_id, sort, scene_code, name, minutes, fixed_time_text, description, space_text,
       people_text, patient_role_text, preparation_text, note, field_sources)
    values
      (target_run, new_sort, new_code, new_scene ->> 'name', (new_scene ->> 'minutes')::int,
       new_scene ->> 'fixed_time_text', coalesce(new_scene ->> 'description', ''),
       coalesce(new_scene ->> 'space_text', ''), coalesce(new_scene ->> 'people_text', ''),
       coalesce(new_scene ->> 'patient_role_text', ''), coalesce(new_scene ->> 'preparation_text', ''),
       coalesce(new_scene ->> 'note', ''),
       (select jsonb_object_agg(key, actor) from jsonb_object_keys(new_scene) as key) || jsonb_build_object('scene_code', actor))
    returning id into scene.id;
    touched := array_append(touched, scene.id);
  end if;

  saved_at := clock_timestamp();
  if share_id is not null then
    update public.conti_run_shares set edited_at = saved_at where id = share_id;
  end if;
  select coalesce(jsonb_agg(s order by s.sort, s.id), '[]'::jsonb) into saved_scenes
    from public.conti_scenes as s where run_id = target_run and id = any(touched);
  perform set_config('olivia.conti_editor', coalesce(previous_actor, ''), true);
  return jsonb_build_object('editedAt', saved_at, 'scenes', saved_scenes);
end;
$$;

revoke execute on function public.apply_conti_scene_changes(uuid, uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_conti_scene_changes(uuid, uuid, jsonb, jsonb, jsonb) to service_role;

create function public.conti_pending_hospital_edits(run_ids uuid[])
returns table (run_id uuid, scene_id uuid, fields text[], through timestamptz)
language sql stable security invoker set search_path = '' as $$
  select e.run_id, e.scene_id, array_agg(distinct e.field order by e.field), max(e.created_at)
  from public.conti_scene_edits e
  join public.conti_scenes s on s.id = e.scene_id and s.run_id = e.run_id
  where e.run_id = any(run_ids) and e.editor = 'hospital' and e.reviewed_at is null
  group by e.run_id, e.scene_id;
$$;

revoke execute on function public.conti_pending_hospital_edits(uuid[]) from public, anon, authenticated;
grant execute on function public.conti_pending_hospital_edits(uuid[]) to service_role;

notify pgrst, 'reload schema';
