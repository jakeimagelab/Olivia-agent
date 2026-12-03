-- Apply manually after 20261202090000_person_select_gallery_v2.sql.
begin;

alter table public.person_select_deliveries
  drop constraint person_select_deliveries_delivery_kind_check,
  add constraint person_select_deliveries_delivery_kind_check check (
    delivery_kind is null
    or delivery_kind = 'portrait'
    or (delivery_kind = 'closeup' and person_id is not null)
    or (delivery_kind in ('speaker', 'sketch', 'group') and (person_id is null or source_path is not null))
  );

drop index public.person_select_deliveries_gallery_shared_file_idx;
create unique index person_select_deliveries_gallery_shared_file_idx
  on public.person_select_deliveries (event_id, delivery_kind, coalesce(group_label, ''), normalized_file_name)
  where delivery_kind in ('speaker', 'sketch', 'group') and person_id is null and source_path is null;

-- Keep an assigned portrait available to staff when its last attendee is removed.
create or replace function public.reassign_person_select_gallery_primary_owner()
returns trigger language plpgsql set search_path = '' as $$
begin
  with replacements as (
    select delivery.id, (
      select owner.person_id
      from public.person_select_delivery_owners as owner
      where owner.delivery_id = delivery.id and owner.person_id <> old.id
      order by owner.created_at, owner.person_id
      limit 1
    ) as person_id
    from public.person_select_deliveries as delivery
    where delivery.person_id = old.id
      and (delivery.source_path is not null or exists (
        select 1 from public.person_select_delivery_owners as owner
        where owner.delivery_id = delivery.id and owner.person_id = old.id
      ))
  )
  update public.person_select_deliveries as delivery
  set person_id = replacements.person_id, updated_at = clock_timestamp()
  from replacements
  where delivery.id = replacements.id and delivery.person_id = old.id
    and (replacements.person_id is not null or delivery.delivery_kind in ('portrait', 'speaker', 'sketch', 'group'));
  return old;
end;
$$;

create or replace function public.save_person_select_gallery_photo(
  p_event_id uuid, p_delivery_id uuid, p_source_path text, p_file_name text, p_kind text,
  p_owner_ids uuid[], p_staff_label_value text, p_is_staff_label boolean, p_xmp_label text,
  p_size bigint, p_width integer, p_height integer
)
returns uuid language plpgsql set search_path = '' as $$
declare
  delivery_id uuid;
  owner_count integer;
  storage_prefix text := p_event_id::text || '/deliveries/' || p_delivery_id::text || '/v1/';
begin
  perform 1 from public.person_select_events
    where id = p_event_id and delivery_mode = 'gallery' and staff_label_value = p_staff_label_value
    for share;
  if not found then
    raise exception 'Gallery settings changed' using errcode = '40001';
  end if;
  if p_kind is null or p_kind not in ('portrait', 'closeup', 'speaker', 'sketch', 'group')
    or (p_kind = 'closeup' and coalesce(cardinality(p_owner_ids), 0) = 0) then
    raise exception 'Invalid gallery photo kind or ownership' using errcode = '22023';
  end if;
  perform 1 from public.person_select_people
    where event_id = p_event_id and id = any(p_owner_ids)
    order by id for key share;
  get diagnostics owner_count = row_count;
  if owner_count <> coalesce(cardinality(p_owner_ids), 0) then
    raise exception 'Gallery roster changed' using errcode = '40001';
  end if;

  insert into public.person_select_deliveries(
    id, event_id, person_id, display_name, normalized_file_name, delivery_kind, source_path,
    is_staff_label, xmp_label, link_method
  ) values (
    p_delivery_id, p_event_id, p_owner_ids[1], p_file_name, lower(p_file_name), p_kind, p_source_path,
    p_is_staff_label, p_xmp_label, case when owner_count > 0 then 'filename' end
  )
  on conflict (event_id, source_path) where source_path is not null do nothing
  returning id into delivery_id;
  if delivery_id is null then
    select id into strict delivery_id from public.person_select_deliveries
      where event_id = p_event_id and source_path = p_source_path;
    return delivery_id;
  end if;

  insert into public.person_select_delivery_versions(
    delivery_id, version, storage_path_original, storage_path_preview, size, width, height
  ) values (delivery_id, 1, storage_prefix || 'original.jpg', storage_prefix || 'preview.jpg', p_size, p_width, p_height);

  insert into public.person_select_delivery_owners(delivery_id, person_id, created_at)
    select delivery_id, owner_id, now() + ordinal * interval '1 microsecond'
    from unnest(p_owner_ids) with ordinality as owner(owner_id, ordinal);
  return delivery_id;
end;
$$;

create or replace function public.assign_person_select_gallery_photo_owners(
  p_event_id uuid, p_delivery_id uuid, p_owner_ids uuid[], p_expected_updated_at timestamptz default null
)
returns timestamptz language plpgsql set search_path = '' as $$
declare
  photo_kind text;
  photo_updated_at timestamptz;
  owner_count integer;
begin
  perform 1 from public.person_select_events
    where id = p_event_id and delivery_mode = 'gallery' for share;
  if not found then
    raise exception 'Gallery event missing' using errcode = 'P0002';
  end if;

  perform 1 from public.person_select_people
    where event_id = p_event_id and id = any(p_owner_ids)
    order by id for key share;
  get diagnostics owner_count = row_count;
  if owner_count <> coalesce(cardinality(p_owner_ids), 0) then
    raise exception 'Invalid gallery owner IDs' using errcode = '22023';
  end if;

  select delivery_kind, updated_at into photo_kind, photo_updated_at
    from public.person_select_deliveries
    where id = p_delivery_id and event_id = p_event_id and delivery_kind in ('portrait', 'closeup') for update;
  if not found then
    raise exception 'Personal gallery photo missing' using errcode = 'P0002';
  end if;
  if p_expected_updated_at is not null and p_expected_updated_at is distinct from photo_updated_at then
    raise exception 'Gallery photo ownership changed' using errcode = '40001';
  end if;
  if photo_kind = 'closeup' and owner_count = 0 then
    raise exception 'A closeup needs an owner' using errcode = '22023';
  end if;

  delete from public.person_select_delivery_owners where delivery_id = p_delivery_id;
  insert into public.person_select_delivery_owners(delivery_id, person_id, created_at)
    select p_delivery_id, owner_id, now() + ordinal * interval '1 microsecond'
    from unnest(p_owner_ids) with ordinality as owner(owner_id, ordinal);

  update public.person_select_deliveries
    set person_id = p_owner_ids[1], link_method = 'manual', updated_at = clock_timestamp()
    where id = p_delivery_id and event_id = p_event_id returning updated_at into photo_updated_at;
  return photo_updated_at;
end;
$$;

revoke execute on function public.assign_person_select_gallery_photo_owners(uuid, uuid, uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.assign_person_select_gallery_photo_owners(uuid, uuid, uuid[], timestamptz) to service_role;

notify pgrst, 'reload schema';
commit;
