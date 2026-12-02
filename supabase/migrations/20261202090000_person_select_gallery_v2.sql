-- Apply manually after 20261201090000_person_select_event_gallery.sql.
begin;

alter table public.person_select_events
  add column if not exists staff_pin_hash text,
  add column if not exists staff_label_value text not null default '선택';

alter table public.person_select_deliveries
  add column if not exists is_staff_label boolean not null default false,
  add column if not exists source_path text,
  add column if not exists xmp_label text;

create table if not exists public.person_select_delivery_owners (
  delivery_id uuid not null references public.person_select_deliveries(id) on delete cascade,
  person_id uuid not null references public.person_select_people(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (delivery_id, person_id)
);

create index if not exists person_select_delivery_owners_person_idx
  on public.person_select_delivery_owners (person_id, delivery_id);

alter table public.person_select_delivery_owners enable row level security;
revoke all on table public.person_select_delivery_owners from public, anon, authenticated;
grant all on table public.person_select_delivery_owners to service_role;

drop policy if exists "service role full access person_select_delivery_owners" on public.person_select_delivery_owners;
create policy "service role full access person_select_delivery_owners"
  on public.person_select_delivery_owners for all to service_role using (true) with check (true);

alter table public.person_select_deliveries
  drop constraint if exists person_select_deliveries_delivery_kind_check;
alter table public.person_select_deliveries
  add constraint person_select_deliveries_delivery_kind_check check (
    delivery_kind is null
    or (delivery_kind in ('portrait', 'closeup') and person_id is not null)
    or (delivery_kind in ('speaker', 'sketch', 'group') and (person_id is null or source_path is not null))
  );

-- Legacy imports keep their file-name uniqueness. Folder uploads use the full relative path.
drop index if exists public.person_select_deliveries_gallery_person_file_idx;
create unique index person_select_deliveries_gallery_person_file_idx
  on public.person_select_deliveries (event_id, delivery_kind, person_id, normalized_file_name)
  where delivery_kind is not null and person_id is not null and source_path is null;

drop index if exists public.person_select_deliveries_gallery_shared_file_idx;
create unique index person_select_deliveries_gallery_shared_file_idx
  on public.person_select_deliveries (event_id, delivery_kind, coalesce(group_label, ''), normalized_file_name)
  where delivery_kind is not null and person_id is null and source_path is null;

create unique index if not exists person_select_deliveries_gallery_source_path_idx
  on public.person_select_deliveries (event_id, source_path) where source_path is not null;

-- Keep a shared photo when its primary owner's attendee record is removed.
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
    where delivery.person_id = old.id and delivery.source_path is not null
  )
  update public.person_select_deliveries as delivery
  set person_id = replacements.person_id
  from replacements
  where delivery.id = replacements.id
    and (replacements.person_id is not null or delivery.delivery_kind in ('speaker', 'sketch', 'group'));
  return old;
end;
$$;

revoke execute on function public.reassign_person_select_gallery_primary_owner() from public, anon, authenticated;
drop trigger if exists reassign_person_select_gallery_primary_owner on public.person_select_people;
create trigger reassign_person_select_gallery_primary_owner
  before delete on public.person_select_people
  for each row execute function public.reassign_person_select_gallery_primary_owner();

-- Commit ownership and the file version together, before any public request can see the delivery.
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
    or (p_kind in ('portrait', 'closeup') and coalesce(cardinality(p_owner_ids), 0) = 0) then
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

revoke execute on function public.save_person_select_gallery_photo(uuid, uuid, text, text, text, uuid[], text, boolean, text, bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.save_person_select_gallery_photo(uuid, uuid, text, text, text, uuid[], text, boolean, text, bigint, integer, integer) to service_role;

notify pgrst, 'reload schema';
commit;
